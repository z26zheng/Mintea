import { useMemo, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import {
  MAX_DEBT_APR_BASIS_POINTS,
  estimateDebtPayoff,
  formatBudgetAmount,
  formatMoney,
  formatMonthLabel,
  isValidIsoDate,
  isDebtForecastAccount,
  isPlanningAmount,
  MAX_PLAN_CENTS,
  parseBudgetAmount,
  planningMonth,
  reportCurrencyCode,
  type CashDebtForecastPlan,
  type DebtEstimate,
  type DebtForecastPlan,
  type PortfolioDebtForecastPlan,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { Button, Card, Field, IconBadge, Money, SegmentedControl } from '../ui';
import { DebtForecastEditor } from './DebtForecastEditor';
import { DebtPortfolioPlanner } from './DebtPortfolioPlanner';
import { MoneyField, PlanFigure, PlanHeading, readPlanMoney } from './fields';
import { usePlanAccounts } from './usePlanAccounts';

const PAYMENTS_PER_PAGE = 6;
const INPUTS = { balance: '', apr: '', minimum: '', extra: '', target: '' };

function Timeline({
  estimate, baseline, today,
}: {
  estimate: DebtEstimate;
  baseline: DebtEstimate | null;
  today: string;
}) {
  const maxMonths = Math.max(estimate.payments.length, baseline?.payments.length ?? 0, 1);
  return (
    <View className="gap-3">
      <Text accessibilityRole="header" className="text-sm font-semibold text-ink-900 dark:text-ink-50">Time to payoff</Text>
      {[
        { title: 'Minimum only', estimate: baseline, tone: 'bg-[#7A89DE] dark:bg-[#9BAAF9]' },
        { title: 'Your payment', estimate, tone: 'bg-mint-600' },
      ].map((track) => {
        const months = track.estimate?.payments.length ?? 0;
        const paid = track.estimate?.status === 'paid';
        const label = paid ? months ? formatMonthLabel(planningMonth(today, months)) : 'Paid off' : 'No payoff estimate';
        return (
          <View key={track.title} accessible accessibilityLabel={`${track.title}, ${label}${paid && months ? `, ${months} months` : ''}`} className="gap-1.5">
            <View className="flex-row flex-wrap justify-between gap-x-3">
              <Text className="text-xs text-ink-600 dark:text-ink-300">{track.title}</Text>
              <Text className="text-xs font-medium text-ink-900 dark:text-ink-50">{label}</Text>
            </View>
            {paid ? (
              <View className="h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                <View className={`h-full rounded-full ${track.tone}`} style={{ width: `${Math.round(months / maxMonths * 100)}%` }} />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function SingleDebtPayoff({ today, active, onForecast }: {
  today: string; active: boolean; onForecast: (plan: DebtForecastPlan) => void;
}) {
  const access = usePlanAccounts(active);
  const available = (access.accounts ?? []).filter((account) =>
    !account.is_hidden && !account.is_asset && account.deleted_at === null &&
    (account.type === 'credit' || account.type === 'loan') &&
    account.current_balance_cents < 0 && reportCurrencyCode(account.currency),
  );

  const [accountId, setAccountId] = useState<string | null>(null);
  const [form, setForm] = useState(INPUTS);
  const [scheduleLimit, setScheduleLimit] = useState(0);
  const [showAccounts, setShowAccounts] = useState(false);
  const [reviewingForecast, setReviewingForecast] = useState(false);
  const selected = available.find((account) => account.id === accountId);
  const currency = reportCurrencyCode(selected?.currency) ?? 'USD';
  const unavailable = accountId !== null && !selected;
  const balance = unavailable ? null : readPlanMoney(form.balance);
  const apr = parseBudgetAmount(decimalKeyboardAmount(form.apr, Platform.OS) ?? '');
  const minimum = readPlanMoney(form.minimum);
  const extra = readPlanMoney(form.extra || '0');
  const payment = minimum !== null && extra !== null ? minimum + extra : null;
  const paymentOutOfRange = payment !== null && !isPlanningAmount(payment);
  const validAPR = apr !== null && apr <= MAX_DEBT_APR_BASIS_POINTS;
  const estimate = useMemo(() =>
    balance !== null && validAPR && payment !== null ? estimateDebtPayoff(balance, apr, payment) : null,
  [balance, validAPR, apr, payment]);
  const baseline = useMemo(() =>
    balance !== null && validAPR && minimum !== null ? estimateDebtPayoff(balance, apr, minimum) : null,
  [balance, validAPR, apr, minimum]);
  const cleared = estimate?.status === 'paid';
  const months = estimate?.payments.length ?? 0;
  const target = form.target.trim();
  const validTarget = !target || isValidIsoDate(target + '-01');
  const makesTarget = cleared && target && validTarget && planningMonth(today, months).slice(0, 7) <= target;
  const interestSaved = cleared && baseline?.status === 'paid'
    ? baseline.interestCents - estimate.interestCents
    : null;
  const monthsSaved = cleared && baseline?.status === 'paid' ? baseline.payments.length - months : null;
  const anyInput = Object.values(form).some(Boolean);
  const canForecast = active && selected && access.userId && access.householdId &&
    isDebtForecastAccount(selected, access.userId, access.householdId) &&
    balance === -selected.current_balance_cents && cleared && estimate.payments.some((row) => row.paymentCents > (minimum ?? 0));


  function update(key: keyof typeof INPUTS, value: string) {
    setForm((previous) => ({ ...previous, [key]: value }));
    setScheduleLimit(0);
  }

  function pick(id: string | null) {
    const account = available.find((row) => row.id === id);
    setAccountId(id);
    setForm({ ...INPUTS, balance: account ? formatBudgetAmount(-account.current_balance_cents) : '' });
    setScheduleLimit(0);
  }

  return (
    <View className="gap-4 xl:flex-row xl:items-start">
      <Card className="min-w-0 gap-4 rounded-[22px] p-4 sm:p-5 xl:flex-1">
        <PlanHeading title="Find your payoff date" detail="See how a larger monthly payment changes the time and interest left on one debt." />
        {available.length ? (
          <View className="items-start gap-2">
            {selected ? <Text className="text-sm font-medium text-ink-700 dark:text-ink-200">Starting balance from {selected.name}</Text> : null}
            <Button label={showAccounts ? 'Hide accounts' : selected ? 'Change account' : 'Use an account balance'}
              variant="secondary" onPress={() => setShowAccounts(!showAccounts)} />
            {showAccounts ? <View className="flex-row flex-wrap gap-2">
                {available.map((account) => {
                  const active = account.id === accountId;
                  return (
                    <Pressable
                      key={account.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      aria-pressed={active}
                      onPress={() => pick(account.id)}
                      className={`min-h-11 min-w-0 max-w-full justify-center rounded-xl border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${active ? 'border-mint-300 bg-mint-50 dark:border-mint-800 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}
                    >
                      <Text className="max-w-[180px] text-sm font-medium text-ink-900 dark:text-ink-50" numberOfLines={1}>{account.name}</Text>
                    </Pressable>
                  );
                })}
                <Button label="Enter manually" variant="ghost" onPress={() => pick(null)} />
            </View> : null}
          </View>
        ) : (
          <Text className="text-sm leading-5 text-ink-500 dark:text-ink-400">
            {access.checking ? 'Checking for visible credit and loan accounts…' : 'Enter a balance by hand to model a debt.'}
          </Text>
        )}
        {unavailable && !access.checking ? (
          <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
            <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">The selected account is unavailable. Enter the debt manually or choose another account.</Text>
            <Button label="Switch to manual entry" variant="secondary" className="self-start" onPress={() => pick(null)} />
          </View>
        ) : null}
        {access.error ? <Button label="Retry account access" variant="ghost" className="self-start" onPress={() => { void access.retry(); }} /> : null}
        <View className="flex-row flex-wrap gap-3">
          <MoneyField label={`Balance (${currency})`} value={unavailable ? '' : form.balance} onChange={(value) => {
            if (unavailable) setAccountId(null);
            update('balance', value);
          }} error={!unavailable && form.balance && balance === null ? 'Enter a valid balance.' : undefined} />
          <Field label="APR (%)" accessibilityLabel="Annual percentage rate" className="min-w-[118px] flex-1" value={form.apr} onChangeText={(value) => update('apr', value)} placeholder="18.99" keyboardType="decimal-pad" maxLength={8} error={form.apr && !validAPR ? 'Enter an APR from 0% to 1,000%.' : undefined} />
        </View>
        {selected && balance !== -selected.current_balance_cents ? (
          <Button label="Use current account balance" variant="ghost" className="self-start"
            onPress={() => update('balance', formatBudgetAmount(-selected.current_balance_cents))} />
        ) : null}
        <View className="flex-row flex-wrap gap-3">
          <MoneyField label="Monthly minimum" value={form.minimum} onChange={(value) => update('minimum', value)} error={form.minimum && minimum === null ? 'Enter a valid payment.' : undefined} />
          <MoneyField label="Extra per month" value={form.extra} onChange={(value) => update('extra', value)}
            error={form.extra && extra === null ? 'Enter a valid payment.' : paymentOutOfRange
              ? `Combined monthly payment must be at most ${formatMoney(MAX_PLAN_CENTS, { currency })}.` : undefined} />
        </View>
        <Field label="Payoff target (optional)" accessibilityLabel="Payoff target month" className="sm:max-w-[240px]" value={form.target} onChangeText={(value) => update('target', value)} placeholder="YYYY-MM" maxLength={7} autoCorrect={false} error={validTarget ? undefined : 'Enter a month as YYYY-MM.'} />
      </Card>

      {estimate && !unavailable ? (
        <Card className="min-w-0 gap-4 overflow-hidden rounded-[22px] p-4 sm:p-5 xl:flex-1">
          {estimate.status === 'under-interest' ? (
            <PlanHeading
              title={estimate.firstInterestCents > 0 ? 'The balance would not go down' : 'Set a monthly payment'}
              detail={estimate.firstInterestCents > 0 ? `Estimated first-month interest is ${formatMoney(estimate.firstInterestCents, { currency })}. The monthly payment needs to exceed it to reduce the balance.` : 'A positive payment is needed to reduce the balance.'}
            />
          ) : estimate.status === 'beyond-horizon' ? (
            <PlanHeading title="Payoff is beyond 50 years" detail="Try a larger payment to compare a shorter schedule." />
          ) : (
            <>
              <PlanHeading
                title={months > 0 ? `Estimated payoff ${formatMonthLabel(planningMonth(today, months))}` : 'Already paid off'}
                detail={months > 0 ? `${months} monthly ${months === 1 ? 'payment' : 'payments'}${monthsSaved ? ` · ${monthsSaved} ${monthsSaved === 1 ? 'month' : 'months'} sooner than the minimum` : ''}` : undefined}
              />
              {months > 0 ? (
                <>
                  <View className="flex-row flex-wrap gap-3">
                    <PlanFigure label="Monthly payment budget" currency={currency} cents={payment ?? 0} />
                    <PlanFigure label="Estimated interest" currency={currency} cents={estimate.interestCents} />
                    <PlanFigure label="Estimated total paid" currency={currency} cents={(balance ?? 0) + estimate.interestCents} />
                    {interestSaved !== null && extra !== null && extra > 0 ? <PlanFigure label="Interest saved" currency={currency} cents={interestSaved} /> : null}
                  </View>
                  {target && validTarget ? (
                    <Text className="text-sm text-ink-600 dark:text-ink-300">
                      {makesTarget ? 'Meets' : 'Falls after'} your {formatMonthLabel(target + '-01')} target at this payment.
                    </Text>
                  ) : null}
                  {baseline?.status === 'under-interest' ? (
                    <Text className="text-sm text-ink-600 dark:text-ink-300">The minimum alone would leave the balance in place or growing.</Text>
                  ) : null}
                  <Timeline estimate={estimate} baseline={baseline} today={today} />
                  {canForecast ? <Button label="Test extra payments in Cash flow" className="self-start"
                    onPress={() => setReviewingForecast(true)} /> : selected && extra !== null && extra > 0 ? (
                    <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">Use the current balance of a card or loan you own to preview extra payments in Cash flow.</Text>
                  ) : null}
                  <Button
                    label={scheduleLimit ? 'Hide payment schedule' : 'View payment schedule'}
                    variant="secondary"
                    className="self-start"
                    onPress={() => setScheduleLimit(scheduleLimit ? 0 : PAYMENTS_PER_PAGE)}
                  />
                  {scheduleLimit ? (
                    <View className="gap-1">
                      {estimate.payments.slice(0, scheduleLimit).map((row) => (
                        <View key={row.month} className="gap-1 border-t border-ink-100 py-2.5 dark:border-ink-800">
                          <View className="flex-row items-center justify-between gap-2">
                            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{formatMonthLabel(planningMonth(today, row.month))}</Text>
                            <Money cents={row.paymentCents} currency={currency} size="sm" />
                          </View>
                          <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
                            Interest {formatMoney(row.interestCents, { currency })} · Principal {formatMoney(row.principalCents, { currency })} · Balance {formatMoney(row.balanceCents, { currency })}
                          </Text>
                        </View>
                      ))}
                      {scheduleLimit < estimate.payments.length ? (
                        <Button label="Show more payments" variant="ghost" className="self-start" onPress={() => setScheduleLimit(scheduleLimit + PAYMENTS_PER_PAGE)} />
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : null}
            </>
          )}
          <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
            Estimates use a fixed APR and monthly payment starting next month. Lender terms, daily interest, fees, and new charges can change the result.
          </Text>
        </Card>
      ) : (
        <Card className="min-w-0 items-start gap-3 rounded-[22px] p-4 sm:p-5 xl:flex-1">
          <IconBadge name="calendar-outline" size={42} tone="neutral" />
          <PlanHeading title="Your payoff schedule" detail={anyInput
            ? 'Enter a valid balance, APR, and monthly minimum to see your estimate.'
            : 'Add a balance, APR, and monthly minimum to see a payoff date. Try an extra payment to compare interest and timing.'} />
        </Card>
      )}
      {reviewingForecast && canForecast && selected && minimum !== null && extra !== null && apr !== null ? (
        <DebtForecastEditor debt={selected} accounts={access.accounts ?? []} minimumCents={minimum} extraCents={extra}
          aprBasisPoints={apr} today={today} close={() => setReviewingForecast(false)} apply={(plan) => {
            setReviewingForecast(false);
            onForecast(plan);
          }} />
      ) : null}
    </View>
  );
}

export type DebtMode = 'compare' | 'single';

const DEBT_MODES: { value: DebtMode; label: string }[] = [
  { value: 'compare', label: 'Compare debts' },
  { value: 'single', label: 'One debt' },
];

export function DebtPayoff({ today, active, mode, onModeChange, reviewedPortfolio, onPortfolioChange, onForecast }: {
  today: string; active: boolean; mode: DebtMode; onModeChange: (mode: DebtMode) => void;
  reviewedPortfolio: PortfolioDebtForecastPlan | null;
  onPortfolioChange: () => void; onForecast: (plan: CashDebtForecastPlan) => void;
}) {
  const [visitedSingle, setVisitedSingle] = useState(false);
  const compare = mode === 'compare';

  return (
    <View className="gap-4">
      <View className="gap-2 border-y border-ink-200 py-2 dark:border-ink-800 sm:flex-row sm:items-center sm:justify-between">
        <View className="min-w-0 sm:flex-1">
          <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Debt payoff</Text>
          <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">Estimates for this session</Text>
        </View>
        <SegmentedControl
          options={DEBT_MODES}
          value={mode}
          onChange={(next) => {
            if (next === 'single') setVisitedSingle(true);
            onModeChange(next);
          }}
          className="w-full sm:max-w-[320px]"
        />
      </View>
      <View className={compare ? '' : 'hidden'} accessibilityElementsHidden={!compare} importantForAccessibility={compare ? 'auto' : 'no-hide-descendants'}>
        <DebtPortfolioPlanner today={today} active={active && compare} prior={reviewedPortfolio} onForecast={onForecast} onChange={onPortfolioChange} />
      </View>
      {visitedSingle || !compare ? (
        <View className={compare ? 'hidden' : ''} accessibilityElementsHidden={compare} importantForAccessibility={compare ? 'no-hide-descendants' : 'auto'}>
          <SingleDebtPayoff today={today} active={active && !compare} onForecast={onForecast} />
        </View>
      ) : null}
    </View>
  );
}
