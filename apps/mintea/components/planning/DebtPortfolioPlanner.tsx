import { useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import {
  MAX_DEBT_APR_BASIS_POINTS,
  MAX_PAYOFF_MONTHS,
  PLAN_CURRENCY,
  compareDebtPayoffs,
  debtForecastFundingAccounts,
  estimateMinimumDebtPayoff,
  formatBudgetAmount,
  formatMoney,
  isDebtForecastAccount,
  parseBudgetAmount,
  reportCurrencyCode,
  type AccountRow,
  type DebtPayoffStrategy,
  type PortfolioDebt,
  type PortfolioDebtForecastPlan,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon, Field, IconBadge, Money } from '../ui';
import { DebtPortfolioForecastEditor } from './DebtPortfolioForecastEditor';
import { DebtPortfolioResults } from './DebtPortfolioResults';
import { totalEnteredMinimums } from './debtComparison';
import { MoneyField, PlanHeading, readPlanMoney } from './fields';
import { usePlanAccounts } from './usePlanAccounts';

type DebtDraft = {
  id: string;
  name: string;
  balance: string;
  apr: string;
  minimum: string;
  sourceId?: string;
};

type DebtFields = Pick<DebtDraft, 'name' | 'balance' | 'apr' | 'minimum'>;
type AccountPrefill = { id: string; name: string; current_balance_cents: number };
type PortfolioPreview = { strategy: DebtPayoffStrategy; debts: (PortfolioDebt & { account: AccountRow })[] };

function emptyDebt(id: number): DebtDraft {
  return { id: String(id), name: '', balance: '', apr: '', minimum: '' };
}

function readDebt(draft: DebtDraft) {
  const balanceCents = readPlanMoney(draft.balance);
  const aprBasisPoints = parseBudgetAmount(decimalKeyboardAmount(draft.apr, Platform.OS) ?? '');
  const minimumCents = readPlanMoney(draft.minimum);
  if (balanceCents === null || balanceCents === 0 || aprBasisPoints === null ||
      aprBasisPoints > MAX_DEBT_APR_BASIS_POINTS || minimumCents === null) return null;
  return { id: draft.id, balanceCents, aprBasisPoints, minimumCents };
}

function DebtEditor({
  draft, index, name, expanded, canRemove, triggerRef, onToggle, onChange, onRemove, onNext,
}: {
  draft: DebtDraft;
  index: number;
  name: string;
  expanded: boolean;
  canRemove: boolean;
  triggerRef: (element: View | null) => void;
  onToggle: () => void;
  onChange: (key: keyof DebtFields, value: string) => void;
  onRemove: () => void;
  onNext?: () => void;
}) {
  const { colors } = useTheme();
  const firstLabel = `Debt ${index + 1}`;
  const balance = readPlanMoney(draft.balance);
  const apr = parseBudgetAmount(decimalKeyboardAmount(draft.apr, Platform.OS) ?? '');
  const modeled = readDebt(draft);
  return (
    <View className="overflow-hidden rounded-xl border border-ink-200 bg-ink-50 dark:border-ink-800 dark:bg-ink-950">
      <Pressable ref={triggerRef} accessibilityRole="button" accessibilityLabel={`${name}, ${modeled ? `${formatMoney(modeled.balanceCents)} balance, ${formatMoney(modeled.minimumCents)} monthly minimum` : 'details incomplete'}`}
        accessibilityState={{ expanded }} aria-expanded={expanded} onPress={onToggle}
        className="min-h-12 flex-row items-center gap-2 px-3 py-2 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{name}</Text>
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{modeled ? `${formatMoney(modeled.minimumCents)} minimum per month` : 'Balance, APR and minimum needed'}</Text>
        </View>
        {modeled ? <View className="max-w-[40%]"><Money cents={modeled.balanceCents} currency={PLAN_CURRENCY} size="sm" /></View> : null}
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.textMuted} size={16} />
      </Pressable>
      {expanded ? <View className="gap-3 border-t border-ink-200 p-3 dark:border-ink-800">
        <Field
          label="Name (optional)"
          accessibilityLabel={`${firstLabel} name`}
          placeholder={index === 0 ? 'e.g. Credit card' : 'e.g. Personal loan'}
          value={draft.name}
          onChangeText={(value) => onChange('name', value)}
          maxLength={80}
        />
        <View className="flex-row flex-wrap gap-3">
          <MoneyField
            label="Balance (USD)"
            accessibilityLabel={`${firstLabel} balance in US dollars`}
            value={draft.balance}
            onChange={(value) => onChange('balance', value)}
            error={balance === 0 ? 'Enter a positive balance.' : draft.balance && balance === null ? 'Enter a valid balance.' : undefined}
          />
          <Field
            label="APR (%)"
            accessibilityLabel={`${firstLabel} annual percentage rate`}
            className="min-w-[118px] flex-1"
            value={draft.apr}
            onChangeText={(value) => onChange('apr', value)}
            keyboardType="decimal-pad"
            maxLength={8}
            placeholder="18.99"
            error={draft.apr && (apr === null || apr > MAX_DEBT_APR_BASIS_POINTS) ? 'Enter an APR from 0% to 1,000%.' : undefined}
          />
          <MoneyField
            label="Monthly minimum"
            accessibilityLabel={`${firstLabel} monthly minimum payment`}
            value={draft.minimum}
            onChange={(value) => onChange('minimum', value)}
            error={draft.minimum && readPlanMoney(draft.minimum) === null ? 'Enter a valid payment.' : undefined}
          />
        </View>
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          {onNext ? <Button label="Next debt" variant="secondary" onPress={onNext} /> : null}
          {canRemove ? <Button label={`Remove ${name}`} variant="ghost" onPress={onRemove} /> : null}
        </View>
      </View> : null}
    </View>
  );
}

function PortfolioForm({ today, access, active, prior, onForecast, onChange }: {
  today: string; access: ReturnType<typeof usePlanAccounts>; active: boolean; prior?: PortfolioDebtForecastPlan | null;
  onForecast: (plan: PortfolioDebtForecastPlan) => void; onChange: () => void;
}) {
  const { client, userId, householdId } = access;
  const [debts, setDebts] = useState(() => [emptyDebt(1), emptyDebt(2)]);
  const [payment, setPayment] = useState('');
  const [showAccounts, setShowAccounts] = useState(false);
  const [openDebt, setOpenDebt] = useState<string | null>('1');
  const [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<PortfolioPreview>();
  const [notice, setNotice] = useState<string>();
  const nextId = useRef(3);
  const debtTriggers = useRef(new Map<string, View>());
  const linkedAccounts = (access.accounts ?? []).filter((account) => userId && householdId &&
    isDebtForecastAccount(account, userId, householdId) && reportCurrencyCode(account.currency) === PLAN_CURRENCY);
  const available = linkedAccounts.filter((account) => !debts.some((debt) => debt.sourceId === account.id));
  const accountsById = new Map(linkedAccounts.map((account) => [account.id, account]));
  const names = new Map(debts.map((debt, index) => [debt.id, debt.name.trim() || `Debt ${index + 1}`]));
  const monthlyCents = readPlanMoney(payment);
  const combinedMinimum = totalEnteredMinimums(debts.map((debt) => readPlanMoney(debt.minimum)));
  const modeledDebts = useMemo(() => {
    if (debts.length < 2) return null;
    const modeled = debts.map(readDebt);
    return modeled.every((debt) => debt !== null) ? modeled : null;
  }, [debts]);
  const estimate = useMemo(() => modeledDebts && monthlyCents !== null ? compareDebtPayoffs(modeledDebts, monthlyCents) : null,
    [modeledDebts, monthlyCents]);
  const minimumOnly = useMemo(() => modeledDebts ? estimateMinimumDebtPayoff(modeledDebts) : null, [modeledDebts]);
  const firstPayment = estimate?.avalanche.payments[0];
  const reviewedDebts = debts.flatMap((debt) => {
    const account = debt.sourceId ? accountsById.get(debt.sourceId) : undefined;
    const modeled = readDebt(debt);
    return account && modeled && -account.current_balance_cents === modeled.balanceCents ? [{ ...modeled, id: account.id, account }] : [];
  });
  const staleDebts = debts.filter((debt) => {
    const account = debt.sourceId ? accountsById.get(debt.sourceId) : undefined;
    return account && -account.current_balance_cents !== readPlanMoney(debt.balance);
  });
  const funding = reviewedDebts[0] && userId ? debtForecastFundingAccounts(access.accounts ?? [], reviewedDebts[0].account, userId) : [];
  const allLinked = debts.length >= 2 && debts.length === reviewedDebts.length;
  const minimums = new Map(debts.map((debt) => [debt.id, readPlanMoney(debt.minimum) ?? 0]));
  const canPreview = (selected: DebtPayoffStrategy) => {
    const result = estimate?.[selected];
    return allLinked && funding.length > 0 && result?.status === 'paid' && result.payments.slice(0, 3)
      .some(({ debts }) => debts.some((debt) => debt.paymentCents > (minimums.get(debt.id) ?? 0)));
  };

  function changed() {
    setPreview(undefined);
    setRevision((previous) => previous + 1);
    if (prior) {
      setNotice('Portfolio changed. Review a new forecast from either strategy.');
      onChange();
    }
  }

  function updateDebt(id: string, key: keyof DebtFields, value: string) {
    setDebts((previous) => previous.map((debt) => debt.id === id ? { ...debt, [key]: value } : debt));
    if (key !== 'name') changed();
  }

  function selectDebt(id: string) {
    setOpenDebt(id);
    requestAnimationFrame(() => {
      const trigger = debtTriggers.current.get(id);
      if (!trigger) return;
      if (Platform.OS === 'web') trigger.focus();
      else AccessibilityInfo.sendAccessibilityEvent(trigger, 'focus');
    });
  }

  function addDebt(account?: AccountPrefill) {
    const empty = emptyDebt(nextId.current++);
    const blank = account ? debts.find((debt) => !debt.sourceId && !debt.name && !debt.balance && !debt.apr && !debt.minimum) : undefined;
    selectDebt(blank?.id ?? empty.id);
    setDebts((previous) => {
      if (!account) return [...previous, empty];
      if (previous.some((debt) => debt.sourceId === account.id)) return previous;
      const fields = {
        name: account.name,
        balance: formatBudgetAmount(-account.current_balance_cents),
        sourceId: account.id,
      };
      return blank
        ? previous.map((debt) => debt.id === blank.id ? { ...debt, ...fields } : debt)
        : [...previous, { ...empty, ...fields }];
    });
    changed();
  }

  function removeDebt(id: string) {
    const replacement = debts.find((debt) => debt.id !== id);
    if (openDebt === id && replacement) selectDebt(replacement.id);
    setDebts((previous) => previous.length > 1 ? previous.filter((debt) => debt.id !== id) : previous);
    changed();
  }

  return (
    <View className="gap-4 xl:flex-row xl:items-start">
      <Card className="min-w-0 gap-3 rounded-[22px] p-4 sm:p-5 xl:flex-1">
        <PlanHeading
          title="Your debts"
          detail="Add at least two debts, then set the total you can pay per month."
        />
        {userId && householdId ? (
            <Button
              label={showAccounts ? 'Hide my accounts' : 'Use my account balance'}
              variant="secondary"
              className="self-start"
              onPress={() => setShowAccounts(!showAccounts)}
            />
        ) : null}
        {showAccounts ? (
          <View className="gap-2 rounded-2xl border border-ink-200 p-3 dark:border-ink-800">
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Copy a name and balance from one of your visible USD credit or loan accounts. Enter its APR and minimum payment yourself.</Text>
            {access.paused ? (
              <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Connect to check your accounts, or enter balances manually.</Text>
            ) : access.checking ? (
              <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Looking for accounts…</Text>
            ) : access.error ? (
              <View className="items-start gap-1">
                <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Accounts are temporarily unavailable. You can enter balances by hand.</Text>
                <Button label="Retry" variant="ghost" onPress={() => { void access.retry(); }} />
              </View>
            ) : available.length ? (
              <View className="gap-1.5">
                {available.map((account) => (
                  <Pressable
                    key={account.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Use ${account.name} balance of ${formatMoney(-account.current_balance_cents)}`}
                    onPress={() => addDebt(account)}
                    className="min-h-11 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-ink-50 px-3 py-2 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:bg-ink-950 dark:hover:bg-ink-800"
                  >
                    <Text className="min-w-[100px] flex-1 text-sm font-medium text-ink-900 dark:text-ink-50">{account.name}</Text>
                    <Money cents={-account.current_balance_cents} currency={PLAN_CURRENCY} size="sm" />
                  </Pressable>
                ))}
              </View>
            ) : (
              <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">No eligible accounts to add.</Text>
            )}
          </View>
        ) : null}
        <View className="gap-2">
          {debts.map((debt, index) => (
            <DebtEditor key={debt.id} draft={debt} index={index} name={names.get(debt.id) ?? 'Debt'}
              expanded={openDebt === debt.id} canRemove={debts.length > 1}
              triggerRef={(element) => {
                if (element) debtTriggers.current.set(debt.id, element);
                else debtTriggers.current.delete(debt.id);
              }}
              onToggle={() => setOpenDebt(openDebt === debt.id ? null : debt.id)}
              onChange={(key, value) => updateDebt(debt.id, key, value)} onRemove={() => removeDebt(debt.id)}
              onNext={debts[index + 1] ? () => selectDebt(debts[index + 1].id) : undefined} />
          ))}
        </View>
        <Button label="Add another debt" variant="ghost" className="self-start" onPress={() => addDebt()} />
        {staleDebts.length ? <Button label="Use current linked balances" variant="ghost" className="self-start" onPress={() => {
          setDebts((previous) => previous.map((debt) => {
            const account = debt.sourceId ? accountsById.get(debt.sourceId) : undefined;
            return account ? { ...debt, balance: formatBudgetAmount(-account.current_balance_cents) } : debt;
          }));
          changed();
        }} /> : null}
        <View className="gap-2 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
          <MoneyField label="Total monthly payment (USD)" value={payment} onChange={(value) => {
            setPayment(value);
            changed();
          }} error={payment && monthlyCents === null ? 'Enter a valid monthly payment.' : undefined} />
          <Text className="text-sm leading-5 text-mint-900 dark:text-mint-200">
            {combinedMinimum === null ? 'Include all minimum payments in this total.'
              : `Your entered minimums add up to ${formatMoney(combinedMinimum)} per month.`}
          </Text>
          {firstPayment && estimate ? <Text className="text-sm leading-5 text-mint-900 dark:text-mint-200">
            {formatMoney(firstPayment.paymentCents - estimate.avalanche.minimumDueCents)} above minimums in the first payment.
          </Text> : null}
        </View>
        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
          Estimates use fixed APRs and minimums for up to {MAX_PAYOFF_MONTHS / 12} years. The first payment comes next month, after a month of interest. Estimates exclude fees and new charges.
        </Text>
      </Card>
      <View className="min-w-0 gap-3 xl:flex-[1.18]">
        {notice ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">{notice}</Text> : null}
        {estimate ? (
          <DebtPortfolioResults key={revision} estimate={estimate} minimumOnly={minimumOnly} today={today} names={names}
            onAvalanche={canPreview('avalanche') ? () => setPreview({ strategy: 'avalanche', debts: reviewedDebts }) : undefined}
            onSnowball={canPreview('snowball') ? () => setPreview({ strategy: 'snowball', debts: reviewedDebts }) : undefined}
            previewHelp={!allLinked ? 'To preview cash impact, use current balances from your own USD credit and loan accounts for every debt.'
              : !funding.length ? 'An owned USD cash account is needed to preview extra payments.'
                : !canPreview('avalanche') && !canPreview('snowball') ? 'A cash preview needs a feasible payoff with extra payments in the next 90 days.' : undefined} />
        ) : (
          <Card className="flex-row items-start gap-3 rounded-[22px] p-4 sm:p-5">
            <IconBadge name="git-compare-outline" size={42} tone="neutral" />
            <View className="min-w-0 flex-1"><PlanHeading title="Compare payoff strategies" detail="Avalanche pays the highest APR first. Snowball pays the smallest remaining balance first. Both cover minimums first." /></View>
          </Card>
        )}
      </View>
      {preview && monthlyCents !== null ? (
        <DebtPortfolioForecastEditor client={client} debts={allLinked ? reviewedDebts : preview.debts}
          accounts={allLinked ? access.accounts : undefined} checkingAccounts={access.checking} strategy={preview.strategy}
          monthlyPaymentCents={monthlyCents} today={today} prior={prior} visible={active} close={() => setPreview(undefined)}
          apply={(plan) => { setPreview(undefined); setNotice(undefined); onForecast(plan); }} />
      ) : null}
    </View>
  );
}

export function DebtPortfolioPlanner({ today, active, prior, onForecast, onChange }: {
  today: string; active: boolean; prior?: PortfolioDebtForecastPlan | null;
  onForecast: (plan: PortfolioDebtForecastPlan) => void; onChange: () => void;
}) {
  const access = usePlanAccounts(active);
  const currentPlan = prior?.householdId === access.householdId && prior?.userId === access.userId ? prior : null;
  return <PortfolioForm key={`${access.userId ?? ''}:${access.householdId ?? ''}`} today={today} access={access} active={active}
    prior={currentPlan} onForecast={onForecast} onChange={onChange} />;
}
