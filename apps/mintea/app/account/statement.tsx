import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, ScrollView, Text, View, type TextInput } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountsQuery, addBillMonths, billPlansQuery, cardStatementFundingAccounts, formatFullDate,
  isCardStatementPlan, isManualAccountCurrency, isValidIsoDate, manualAccountAmountInput,
  profileQuery, reviewCardStatement, type StatementIssue, queryKeys, saveBillOccurrence, saveCardStatement,
  type AccountRow, type CardStatementInput, type CardStatementPlan, type BillOccurrenceRow,
} from '@mintea/core';

import { accountChoiceLabel, type AccountQualifiers } from '../../lib/accountDisambiguation';
import { useClient, useAuth } from '../../lib/auth';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { decimalFormAmount } from '../../lib/formKeyboard';
import { useDismiss } from '../../lib/useDismiss';
import { useConfirmedAccountQualifiers } from '../../lib/useAccountDisambiguation';
import { useTheme } from '../../lib/theme';
import { useReportingDate } from '../../lib/useReportingDate';
import { BillDateInput } from '../../components/BillDateInput';
import { RequireAuth } from '../../components/RequireAuth';
import { Button, Card, DecorativeIcon, ErrorNotice, Field, Loading, ModalHeader, Money, Screen } from '../../components/ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const label = 'text-sm font-semibold text-ink-900 dark:text-ink-100';
type StatementEditor = { plan?: CardStatementPlan; override?: BillOccurrenceRow };

function StatementForm({ card, funding, accountQualifiers, today, existing, cancel, refresh, saved }: {
  card: AccountRow;
  funding: AccountRow[];
  accountQualifiers: AccountQualifiers;
  today: string;
  existing: StatementEditor;
  cancel: () => void;
  refresh: () => void;
  saved: (id: string) => void;
}) {
  const client = useClient();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const { plan, override } = existing;
  const currency = card.currency.trim().toUpperCase();
  const lastDueDate = addBillMonths(today, 12);
  const [selectedDate, setStatementDate] = useState(plan?.statement_date);
  const statementDate = selectedDate ?? today;
  const [dueDate, setDueDate] = useState(override?.moved_date ?? plan?.anchor_date ?? '');
  const [amount, setAmount] = useState(plan ? manualAccountAmountInput(plan.statement_amount_cents, true) : '');
  const [minimum, setMinimum] = useState(plan ? manualAccountAmountInput(plan.statement_minimum_cents, true) : '');
  const [planned, setPlanned] = useState(plan?.statement_planned_cents != null ? manualAccountAmountInput(plan.statement_planned_cents, true) : '');
  const [fundingId, setFundingId] = useState(plan?.account_id ?? '');
  const fundingTabStop = funding.find((account) => account.id === fundingId) ?? funding[0];
  const [problem, setProblem] = useState<StatementIssue | null>(null);
  const statementInput = useRef<TextInput>(null);
  const dueInput = useRef<TextInput>(null);
  const amountInput = useRef<TextInput>(null);
  const minimumInput = useRef<TextInput>(null);
  const plannedInput = useRef<TextInput>(null);
  const firstAccount = useRef<View>(null);
  const [review, setReview] = useState<CardStatementInput | null>(null);
  const [reviewDay, setReviewDay] = useState('');
  const inFlight = useRef(false);
  const reviewTitle = useRef<Text>(null);
  const [reload, setReload] = useState(false);
  const makeSave = useMutation({
    networkMode: 'always',
    mutationFn: (input: CardStatementInput) => saveCardStatement(client, card.household_id, input, plan),
    onSuccess: async (id) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recurring-bill-plans'] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
      ]);
      saved(id);
    },
    onError: (error: Error & { code?: string }) => {
      if (error.code === '40001' || error.code === '23505') setReload(true);
    },
    onSettled: () => { inFlight.current = false; },
  });

  useEffect(() => {
    if (!reviewTitle.current) return;
    if (Platform.OS === 'web') reviewTitle.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(reviewTitle.current, 'focus');
  }, [review]);

  useEffect(() => {
    if (!problem) return;
    if (problem.field === 'fundingId') {
      if (Platform.OS === 'web') firstAccount.current?.focus();
      else if (firstAccount.current) AccessibilityInfo.sendAccessibilityEvent(firstAccount.current, 'focus');
      return;
    }
    const fields = { statementDate: statementInput, dueDate: dueInput, amount: amountInput, minimum: minimumInput, planned: plannedInput };
    fields[problem.field].current?.focus();
  }, [problem]);

  function formField(field: StatementIssue['field'], update: (value: string) => void) {
    return (value: string) => {
      if (field === problem?.field || (field === 'statementDate' && problem?.field === 'dueDate') ||
          (field === 'amount' && problem?.field === 'minimum') ||
          ((field === 'amount' || field === 'minimum') && problem?.field === 'planned')) setProblem(null);
      update(value);
    };
  }

  function prepare() {
    if (reload || !funding.length || inFlight.current) return;
    const statementAmount = decimalFormAmount(amount);
    const minimumAmount = decimalFormAmount(minimum);
    const plannedAmount = decimalFormAmount(planned);
    if (statementAmount === null || minimumAmount === null || plannedAmount === null) {
      setProblem({
        field: statementAmount === null ? 'amount' : minimumAmount === null ? 'minimum' : 'planned',
        message: 'Enter an amount with up to two decimal places.',
      });
      return;
    }
    const result = reviewCardStatement({
      cardId: card.id, currency, statementDate, dueDate,
      amount: statementAmount, minimum: minimumAmount, planned: plannedAmount, fundingId,
    }, today, funding);
    if ('issue' in result) {
      setProblem(result.issue);
      return;
    }
    setProblem(null);
    setReview(result.input);
    setReviewDay(today);
    makeSave.reset();
  }

  const reviewedAccount = review ? funding.find(({ id }) => id === review.paymentAccountId) : undefined;
  const calendarChanged = Boolean(review && reviewDay !== today);
  return (
    <Card className="gap-4 p-4 sm:p-5">
      <Text ref={reviewTitle} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-lg font-semibold text-ink-900 dark:text-ink-50">
        {review ? 'Review planned payment' : plan ? 'Edit statement' : 'Plan a statement'}
      </Text>
      {review && reviewedAccount ? (
        <>
          <View className="gap-2 rounded-xl bg-mint-50 p-4 dark:bg-mint-950/60">
            <Text className={label}>Planned for {formatFullDate(review.dueDate)}</Text>
            <Money cents={review.plannedCents ?? review.statementCents} currency={currency} size="lg" />
            <Text className={detail}>From {accountChoiceLabel(reviewedAccount, accountQualifiers)} to {accountChoiceLabel(card, accountQualifiers)}</Text>
          </View>
          <View className="gap-1">
            <Text className={detail}>Statement closed {formatFullDate(review.statementDate)}</Text>
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text className={detail}>Statement balance</Text><Money cents={review.statementCents} currency={currency} size="sm" />
            </View>
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text className={detail}>Minimum due</Text><Money cents={review.minimumCents} currency={currency} size="sm" />
            </View>
          </View>
          <View className="gap-1">
            <Text className={label}>Mintea doesn’t move money.</Text>
            <Text className={detail}>Save a private reminder in Bills and include this amount in your cash forecast. Make the payment with your bank.</Text>
          </View>
          {makeSave.error ? <ErrorNotice message={makeSave.error.message} /> : null}
          {calendarChanged ? <ErrorNotice message="The household date changed. Go back and review these dates again." /> : null}
          {reload ? <Button label="Reload statements" variant="secondary" onPress={refresh} /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Save statement plan" loading={makeSave.isPending} disabled={reload || calendarChanged} onPress={() => {
              if (inFlight.current || reload || calendarChanged) return;
              inFlight.current = true;
              makeSave.mutate(review);
            }} />
            <Button label="Back" variant="ghost" disabled={makeSave.isPending || reload} onPress={() => setReview(null)} />
          </View>
        </>
      ) : review ? (
        <>
          <ErrorNotice message="The payment account is unavailable. Choose an available account before reviewing again." />
          <Button label={reload ? 'Reload statements' : 'Back'} variant="secondary" onPress={reload ? refresh : () => setReview(null)} />
        </>
      ) : (
        <>
          <View className="gap-3 sm:flex-row">
            <View className="min-w-0 sm:flex-1"><BillDateInput ref={statementInput} label="Statement date" value={statementDate}
              today={today} max={today} min="1900-01-01" onChange={formField('statementDate', setStatementDate)}
              error={problem?.field === 'statementDate' ? problem.message : undefined}
              returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => dueInput.current?.focus()} /></View>
            <View className="min-w-0 sm:flex-1"><BillDateInput ref={dueInput} label="Payment due date" value={dueDate}
              today={today} min={isValidIsoDate(statementDate) && statementDate <= today && statementDate >= '1900-01-01' ? statementDate : '1900-01-01'}
              max={lastDueDate} onChange={formField('dueDate', setDueDate)}
              error={problem?.field === 'dueDate' ? problem.message : undefined}
              returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => amountInput.current?.focus()} /></View>
          </View>
          <View className="gap-3 sm:flex-row">
            <Field ref={amountInput} label={`Statement balance (${currency})`} keyboardType="decimal-pad"
              onChangeText={formField('amount', setAmount)} value={amount} maxLength={24} className="min-w-0 sm:flex-1"
              error={problem?.field === 'amount' ? problem.message : undefined}
              returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => minimumInput.current?.focus()} />
            <Field ref={minimumInput} label={`Minimum due (${currency})`} keyboardType="decimal-pad"
              onChangeText={formField('minimum', setMinimum)} value={minimum} maxLength={24} className="min-w-0 sm:flex-1"
              error={problem?.field === 'minimum' ? problem.message : undefined}
              returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => plannedInput.current?.focus()} />
          </View>
          <Field ref={plannedInput} label={`Planned payment (${currency})`} description="Optional. Leave blank to plan the full statement balance."
            keyboardType="decimal-pad" onChangeText={formField('planned', setPlanned)} value={planned} maxLength={24}
            error={problem?.field === 'planned' ? problem.message : undefined} returnKeyType="done" submitBehavior="submit" onSubmitEditing={prepare} />
          <View accessibilityRole="radiogroup" accessibilityLabel="Payment account" className="gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            <Text className={label}>Payment account</Text>
            {funding.map((account, index) => {
              const checked = account.id === fundingId;
              const accountLabel = accountChoiceLabel(account, accountQualifiers);
              return <Pressable key={account.id} ref={index === 0 ? firstAccount : undefined} accessibilityRole="radio" accessibilityLabel={accountLabel} accessibilityState={{ checked }} aria-checked={checked}
                tabIndex={Platform.OS === 'web' ? (account === fundingTabStop ? 0 : -1) : undefined}
                onPress={() => formField('fundingId', setFundingId)(account.id)}
                className={`min-h-12 flex-row items-center gap-3 rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${checked
                  ? 'border-mint-500 bg-mint-50 dark:bg-mint-950/60'
                  : 'border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900'}`}>
                <DecorativeIcon name={checked ? 'radio-button-on' : 'radio-button-off'} size={20} color={checked ? colors.accent : colors.textMuted} />
                <Text className="min-w-0 flex-1 text-sm font-medium text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{accountLabel}</Text>
              </Pressable>;
            })}
            {!funding.length ? <Text className={detail}>Add an available {currency} cash account to plan this payment.</Text> : null}
            {problem?.field === 'fundingId' ? <Text accessibilityRole="alert" className="text-sm leading-5 text-negative dark:text-red-300">{problem.message}</Text> : null}
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Review payment" onPress={prepare} disabled={!funding.length || reload} />
            <Button label="Cancel" variant="ghost" onPress={cancel} />
          </View>
        </>
      )}
    </Card>
  );
}

function AccountStatements() {
  const { id, plan: planId } = useLocalSearchParams<{ id?: string; plan?: string }>();
  const client = useClient();
  const { session } = useAuth();
  const router = useRouter();
  const close = useDismiss(id ? { pathname: '/account/[id]', params: { id } } : '/(tabs)/accounts');
  const queryClient = useQueryClient();
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const accounts = useQuery({
    ...accountsQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  const userId = session?.user.id ?? '';
  const accountQualifiers = useConfirmedAccountQualifiers(accounts, profile, userId);
  const calendar = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused && profile.data.id === userId
    ? profile.data : undefined;
  const householdId = calendar?.household_id ?? '';
  const householdDay = useReportingDate(calendar?.timezone ?? 'UTC');
  const today = calendar ? householdDay : '';
  const tracked = useQuery({
    ...billPlansQuery(client, { householdId, userId }), enabled: Boolean(householdId && userId),
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchInterval: 60_000,
  });
  const card = accounts.data?.find((account) => account.id === id && account.household_id === householdId &&
    account.type === 'credit' && !account.is_asset && !account.is_hidden && !account.deleted_at && !account.merged_into_account_id);
  const funding = useMemo(() => card ? cardStatementFundingAccounts(card, accounts.data ?? []) : [], [card, accounts.data]);
  const availableFunding = useMemo(() => new Set(funding.map(({ id: accountId }) => accountId)), [funding]);
  const statements = useMemo(() => (tracked.data?.plans ?? []).filter(isCardStatementPlan)
    .filter((plan) => plan.card_account_id === card?.id && availableFunding.has(plan.account_id))
    .sort((a, b) => b.statement_date.localeCompare(a.statement_date)), [tracked.data?.plans, card?.id, availableFunding]);
  const overrides = useMemo(() => new Map((tracked.data?.overrides ?? []).map((override) => [override.bill_id, override])),
    [tracked.data?.overrides]);
  const [editor, setEditor] = useState<StatementEditor | null>(null);
  const [recentlySaved, setRecentlySaved] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const listTitle = useRef<Text>(null);
  const restoreListFocus = useRef(false);
  const requested = useRef<string | null>(null);
  const canPlan = card && isManualAccountCurrency(card.currency.trim().toUpperCase());
  const checked = accounts.isFetchedAfterMount && (!householdId || tracked.isFetchedAfterMount);
  const unavailable = accounts.isError || accounts.isPaused || profile.isError || profile.isPaused || tracked.isError || tracked.isPaused;
  const ready = today && canPlan && checked && !unavailable && !accounts.isFetching && !profile.isFetching && !tracked.isFetching;
  useEffect(() => {
    if (!planId || !ready || requested.current === planId) return;
    requested.current = planId;
    const plan = statements.find(({ id: itemId }) => itemId === planId);
    if (plan) setEditor({ plan, override: overrides.get(plan.id) });
  }, [planId, ready, statements, overrides]);
  useEffect(() => {
    if (editor || refreshing || !restoreListFocus.current || !listTitle.current) return;
    restoreListFocus.current = false;
    if (Platform.OS === 'web') listTitle.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(listTitle.current, 'focus');
  }, [editor, refreshing]);

  function leaveEditor() {
    restoreListFocus.current = true;
    setEditor(null);
  }

  async function refreshStatements() {
    setRefreshing(true);
    leaveEditor();
    try {
      await Promise.all([accounts.refetch(), profile.refetch(), ...(householdId ? [tracked.refetch()] : [])]);
    } finally {
      setRefreshing(false);
    }
  }

  const markOccurrence = useMutation({
    mutationFn: ({ statement, override, status }: {
      statement: CardStatementPlan; override?: BillOccurrenceRow; status: 'expected' | 'paid';
    }) => saveBillOccurrence(client, {
      bill_id: statement.id, nominal_date: statement.anchor_date, status,
      moved_date: override?.moved_date ?? null, ignored_payment_ids: override?.ignored_payment_ids ?? [],
    }, override?.updated_at ?? null, statement.updated_at),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['recurring-bill-plans', userId, householdId] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
      ]);
    },
  });

  function showInBills(statementId: string) {
    router.dismissTo({ pathname: '/(tabs)/bills', params: { fromStatement: statementId } });
  }

  return (
    <Screen maxWidth="3xl">
      <ModalHeader title="Card statements" subtitle={checked && !unavailable && card ? accountChoiceLabel(card, accountQualifiers) : undefined} onClose={close} />
      <ScrollView contentContainerClassName="gap-4 p-4 pb-16" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        {unavailable ? (
          <ErrorNotice message="Could not verify this card or its statements." onRetry={() => {
            void Promise.all([accounts.refetch(), profile.refetch(), ...(householdId ? [tracked.refetch()] : [])]);
          }} />
        ) : refreshing || !checked || !profile.isFetchedAfterMount ? <Loading label="Loading card statements" />
          : !today ? <ErrorNotice message="Could not verify the household calendar." onRetry={() => void profile.refetch()} />
          : !card ? <ErrorNotice message="This credit card is unavailable." />
          : !canPlan ? <Text className={detail}>Manual statement plans support currencies with two decimal places.</Text>
          : editor?.plan && !statements.some(({ id }) => id === editor.plan?.id) ? (
            <ErrorNotice message="The statement or its payment account is unavailable." onRetry={() => { void refreshStatements(); }} />
          ) : editor ? (
            <StatementForm key={editor.plan?.id ?? 'new'} card={card} funding={funding} accountQualifiers={accountQualifiers} existing={editor} today={today}
              cancel={leaveEditor} refresh={refreshStatements} saved={(statementId) => { leaveEditor(); setRecentlySaved(statementId); }} />
          ) : (
            <>
              <View className="flex-row flex-wrap items-center justify-between gap-3">
                <Text ref={listTitle} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Planned payments</Text>
                <Button label="Plan a statement" onPress={() => { setRecentlySaved(null); setEditor({}); }} />
              </View>
              {planId && ready && !statements.some(({ id }) => id === planId) ? <ErrorNotice message="This statement is unavailable." /> : null}
              {markOccurrence.error ? <ErrorNotice message={markOccurrence.error.message} /> : null}
              {recentlySaved ? <Text accessibilityLiveRegion="polite" className={detail}>Statement plan saved.</Text> : null}
              {!statements.length ? <Text className={detail}>Record your statement balance and due date to plan a payment.</Text> : null}
              {statements.map((statement) => {
                const override = overrides.get(statement.id);
                const dueDate = override?.moved_date ?? statement.anchor_date;
                const matched = tracked.data?.statementPayments.some((payment) => payment.bill_id === statement.id &&
                  payment.plan_revision === statement.updated_at && payment.occurrence_revision === (override?.updated_at ?? null));
                const status = statement.state === 'hidden' ? 'Hidden in Bills' : override?.status === 'paid' ? 'Marked paid'
                  : override?.status === 'skipped' ? 'Skipped' : matched ? 'Posted transfer' : dueDate < today ? 'Past due' : 'Planned';
                return <Card key={statement.id} className="gap-2 p-4">
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <Text className={label}>Statement {formatFullDate(statement.statement_date)}</Text>
                    <Money cents={statement.amount_cents} currency={statement.currency} size="sm" />
                  </View>
                  <Text className={detail}>Due {formatFullDate(dueDate)} · {status}</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Edit statement" variant="secondary" onPress={() => setEditor({ plan: statement, override })} />
                    {statement.state === 'tracked' && dueDate >= addBillMonths(today, -12) ? (
                      <Button label="View in Bills" variant={recentlySaved === statement.id ? 'primary' : 'ghost'} onPress={() => showInBills(statement.id)} />
                    ) : statement.state === 'tracked' && !matched && override?.status !== 'skipped' ? (
                      <Button label={override?.status === 'paid' ? 'Undo paid mark' : 'Mark paid'} variant="ghost"
                        loading={markOccurrence.isPending && markOccurrence.variables?.statement.id === statement.id}
                        disabled={markOccurrence.isPending}
                        onPress={() => markOccurrence.mutate({ statement, override, status: override?.status === 'paid' ? 'expected' : 'paid' })} />
                    ) : null}
                  </View>
                </Card>;
              })}
            </>
          )}
      </ScrollView>
    </Screen>
  );
}

export default function CardStatementsRoute() {
  return <RequireAuth><AccountStatements /></RequireAuth>;
}
