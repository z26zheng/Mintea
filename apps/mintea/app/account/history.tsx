import { useReportingDate } from '../../lib/useReportingDate';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, type TextInput, View } from 'react-native';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addBillDays,
  accountBalanceHistoryKey,
  accountBalanceHistoryQuery,
  accountsQuery,
  formatFullDate,
  historicalCurrencyBalancesKey,
  isHistoricalBalanceDate,
  isManualAccountCurrency,
  manualAccountAmountInput,
  manualAccountContribution,
  parseManualAccountAmount,
  prepareBalanceHistoryChanges,
  profileQuery,
  readBalanceHistoryCsv,
  recordedBalanceChartSeries,
  saveManualBalanceHistory,
  type AccountRow,
  type BalanceHistoryChange,
  type BalanceSnapshot,
} from '@mintea/core';

import { BalanceImportReview, type CsvPreview } from '../../components/accounts/BalanceImportReview';
import { BalanceDateComparison } from '../../components/accounts/BalanceDateComparison';
import { BalanceSnapshotValue } from '../../components/accounts/BalanceSnapshotValue';
import { BillDateInput } from '../../components/BillDateInput';
import { FinancialChart } from '../../components/FinancialChart';
import { RequireAuth } from '../../components/RequireAuth';
import { Button, Card, EmptyState, ErrorNotice, Field, IconBadge, Loading, ModalHeader, Money, Screen } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { focusReturnedControl, type FocusTargets } from '../../lib/modalRouteFocus';
import { canPickCsvFiles, pickCsvFile } from '../../lib/pickCsvFile';
import { useDraftExit } from '../../components/useDraftExit';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { normalizeOpeningBalance } from '../../lib/manualAccountEntry';
import { useDismiss } from '../../lib/useDismiss';

const PAGE_SIZE = 20;

type Editor = { date: string; amount: string; original?: BalanceSnapshot };

function AccountHistoryScreen() {
  const { id, add } = useLocalSearchParams<{ id?: string; add?: string }>();
  const { client, session } = useAuth();
  const dismiss = useDismiss('/(tabs)/accounts');
  const accountList = useQuery({ ...accountsQuery(client), refetchOnMount: 'always' });
  const account = typeof id === 'string' ? accountList.data?.find((entry) => entry.id === id) : undefined;

  return (
    <Screen maxWidth="5xl">
      {!account || !session || accountList.isError ? <ModalHeader title="Balance history" headingLevel={1} onClose={dismiss} /> : null}
      {accountList.isPending && accountList.isPaused ? <ErrorNotice message="Reconnect to check this account." onRetry={() => void accountList.refetch()} /> :
        accountList.isPending ? <Loading label="Loading account" /> :
        accountList.isError ? <ErrorNotice message="Could not load this account." onRetry={() => void accountList.refetch()} /> :
          account && session ? <AccountHistory key={JSON.stringify([session.user.id, account.id, account.currency, account.is_asset])} account={account} viewerId={session.user.id} startAdd={add === '1'} /> :
            <EmptyState icon="wallet-outline" title="Account unavailable" message="Choose an available account from Accounts." />}
    </Screen>
  );
}

function AccountHistory({ account, viewerId, startAdd }: { account: AccountRow; viewerId: string; startAdd: boolean }) {
  const { client } = useAuth();
  const focused = useIsFocused();
  const { isLarge } = useBreakpoint();
  const queryClient = useQueryClient();
  const dismiss = useDismiss('/(tabs)/accounts');
  const scroll = useRef<ScrollView>(null);
  const dateInput = useRef<TextInput>(null);
  const amountInput = useRef<TextInput>(null);
  const revealEditor = useRef(startAdd);
  const requestInFlight = useRef(false);
  const returnFocus = useRef<FocusTargets | null>(null);
  const page = useInlineFocus();
  const fileButton = useRef<View>(null);
  const addButton = useRef<View>(null);
  const snapshotsHeading = useRef<Text>(null);
  const history = useQuery(accountBalanceHistoryQuery(client, viewerId, account));
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const timezone = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused &&
    profile.data.id === viewerId && profile.data.household_id === account.household_id ? profile.data.timezone : undefined;
  const householdDay = useReportingDate(timezone ?? 'UTC');
  const today = timezone ? householdDay : '';
  const canManage = account.owner_user_id === viewerId && account.is_manual && !account.plaid_item_id
    && account.type !== 'real_estate' && isManualAccountCurrency(account.currency);
  const direction = account.is_asset ? 1 : -1;
  const balanceLabel = account.is_asset ? 'Balance' : 'Amount owed';

  const [listLimit, setListLimit] = useState(PAGE_SIZE);
  const [editor, setEditor] = useState<Editor | null>(() => startAdd && canManage ? { date: '', amount: '' } : null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [reloading, setReloading] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const chart = useMemo(() => recordedBalanceChartSeries(history.data ?? [], account.currency, account.is_asset),
    [history.data, account.currency, account.is_asset]);
  const snapshots = history.data ?? [];
  const { from, to } = useLocalSearchParams<{ from?: string; to?: string }>();
  const current = account.current_balance_cents * direction;
  const entered = editor ? parseManualAccountAmount(normalizeOpeningBalance(editor.amount, Platform.OS)) : null;
  const unchanged = !!editor?.original && entered === editor.original.balanceCents * direction;
  const sameDate = editor && !editor.original ? snapshots.find((row) => row.date === editor.date) : undefined;
  const unchangedNew = !!sameDate && entered === sameDate.balanceCents * direction;

  const canEdit = canManage && Boolean(today) && history.isSuccess && !history.isPaused && !history.isFetching;
  const csvContext = useRef({ today, canEdit, snapshots });
  useLayoutEffect(() => { csvContext.current = { today, canEdit, snapshots }; }, [today, canEdit, snapshots]);
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (changes: BalanceHistoryChange[]) => saveManualBalanceHistory(client, account, changes),
    onSuccess: async (result) => {
      setEditor(null);
      setPreview(null);
      setStatus(result.added || result.corrected
        ? [result.added ? result.added + ' added' : null, result.corrected ? result.corrected + ' corrected' : null].filter(Boolean).join(' · ')
        : 'These balances were already saved.');
      await Promise.all([
        accountBalanceHistoryKey, historicalCurrencyBalancesKey, ['financial-chart'], ['net-worth'],
        ['holdings', viewerId, account.household_id, 'return', account.id],
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
    onSettled: () => { requestInFlight.current = false; },
  });

  const busy = save.isPending || readingFile || reloading;
  const exit = useDraftExit({
    dirty: Boolean(preview || (editor && (editor.original
      ? !unchanged
      : editor.date || editor.amount))),
    busy, dismiss,
    message: preview ? 'The file preview will close. No balances will be imported.' : 'Your unsaved snapshot will be cleared.',
    onSave: editor && canEdit ? saveEntry : undefined,
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || editor || preview || busy || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!focused) return;
    const frame = requestAnimationFrame(() => { focusReturnedControl(target); });
    return () => cancelAnimationFrame(frame);
  }, [busy, editor, focused, preview]);

  function startEditor(original?: BalanceSnapshot, opener?: unknown) {
    if (!canEdit || requestInFlight.current || readingFile) return;
    if (Platform.OS === 'web') {
      returnFocus.current = {
        opener,
        fallback: () => original ? snapshotsHeading.current : addButton.current ?? snapshotsHeading.current,
      };
    }
    setPreview(null);
    setEditorError(null);
    setFileError(null);
    setStatus(null);
    save.reset();
    setEditor(original ? {
      original, date: original.date, amount: manualAccountAmountInput(original.balanceCents, account.is_asset),
    } : { date: '', amount: '' });
    revealEditor.current = true;
    requestAnimationFrame(() => {
      (original ? amountInput : dateInput).current?.focus();
    });
  }

  function saveChanges(changes: BalanceHistoryChange[]) {
    if (!canEdit || busy || !changes.length || requestInFlight.current) return;
    if (changes.some(({ date }) => !isHistoricalBalanceDate(date, today))) {
      setFileError('One or more dates are no longer before today. Review the file again.');
      return;
    }
    requestInFlight.current = true;
    setStatus(null);
    save.mutate(changes);
  }

  function saveEntry() {
    if (!editor || busy || !canEdit || unchanged || unchangedNew) return;
    const amount = entered;
    if (!isHistoricalBalanceDate(editor.date, today) || amount === null) {
      const invalidDate = !isHistoricalBalanceDate(editor.date, today);
      setEditorError(invalidDate ? 'Enter a date before today.' : 'Enter an amount with up to two decimal places.');
      (invalidDate ? dateInput : amountInput).current?.focus();
      return;
    }
    const expected = editor.original ?? snapshots.find((row) => row.date === editor.date);
    if (expected && !editor.original) {
      page.request('replacement');
      setEditor({ ...editor, original: expected });
      setEditorError(null);
      return;
    }
    setEditorError(null);
    saveChanges([{
      date: editor.date,
      balanceCents: manualAccountContribution(amount, account.is_asset),
      expectedBalanceCents: expected?.balanceCents ?? null,
    }]);
  }

  async function chooseFile() {
    if (!canEdit || readingFile || requestInFlight.current) return;
    if (Platform.OS === 'web') {
      returnFocus.current = { opener: fileButton.current, fallback: () => fileButton.current ?? snapshotsHeading.current };
    }
    page.request('file');
    setReadingFile(true);
    setFileError(null);
    setStatus(null);
    save.reset();
    try {
      const picked = await pickCsvFile();
      if (!picked) { page.cancel(); return; }
      const latest = csvContext.current;
      if (!latest.canEdit) throw new Error('Could not verify the calendar and balance history. Try the file again after refreshing.');
      const incoming = readBalanceHistoryCsv(picked.text, account, latest.today);
      setPreview({ file: picked.name, changes: prepareBalanceHistoryChanges(incoming, latest.snapshots) });
      setPreviewRevision((revision) => revision + 1);
    } catch (error) {
      page.cancel();
      setFileError(error instanceof Error ? error.message : 'Could not read the CSV.');
    } finally {
      setReadingFile(false);
    }
  }

  async function reloadHistory() {
    if (busy) return;
    setReloading(true);
    const refreshed = await history.refetch();
    setReloading(false);
    if (!refreshed.isSuccess || refreshed.isPaused) return;
    if (preview) {
      page.request('file');
      setPreview({ file: preview.file, changes: prepareBalanceHistoryChanges(preview.changes, refreshed.data) });
      setPreviewRevision((revision) => revision + 1);
      save.reset();
      return;
    }
    setEditor(null);
    setPreview(null);
    setEditorError(null);
    setFileError(null);
    save.reset();
    setStatus('History refreshed. Review your snapshot again before saving.');
  }

  const header = (
    <>
      <ModalHeader title="Balance history" headingLevel={1} subtitle={account.name} onClose={exit.close} closeDisabled={busy} />
      {exit.confirmation}
    </>
  );
  if (history.isPaused) return <>{header}<ErrorNotice message="Reconnect to check this balance history." onRetry={() => void history.refetch()} /></>;
  if (history.isPending) return <>{header}<Loading label="Loading balance history" /></>;
  if (history.isError) return <>{header}<ErrorNotice message="Could not verify this account and its balance history. Refresh to check again."
    onRetry={async () => {
      const accounts = await queryClient.fetchQuery({ ...accountsQuery(client), staleTime: 0 }).catch(() => null);
      if (accounts?.some((current) => current.id === account.id && current.updated_at === account.updated_at)) {
        await history.refetch();
      }
    }} /></>;

  const latest = chart.at(-1);
  const latestSnapshot = snapshots[0];
  const currentVerified = account.is_manual || (latestSnapshot?.currency === account.currency.toUpperCase() &&
    Number.isSafeInteger(latestSnapshot.balanceCents) && latestSnapshot.balanceCents === account.current_balance_cents);
  const excludedCurrencies = snapshots.some(({ currency }) => currency !== account.currency.toUpperCase());
  const unsafeChart = chart.some(({ valueCents }) => !Number.isSafeInteger(valueCents));
  return (
    <>
      {header}
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4 pb-16"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        {today && (snapshots.length || (from && to)) ? (
          <BalanceDateComparison key={JSON.stringify([account.id, from, to])} account={account} today={today}
            snapshots={snapshots} from={from} to={to} canEdit={canEdit} busy={busy} checking={history.isFetching}
            correct={(source, opener) => exit.confirmReset(() => startEditor(source, opener))} />
        ) : null}
        <View className={isLarge ? 'flex-row items-start gap-4' : 'gap-4'}>
          <Card className={'gap-4 p-4 ' + (isLarge ? 'min-w-0 flex-[1.4]' : '')}>
            <View className="flex-row flex-wrap items-center gap-3">
              <IconBadge name="analytics-outline" size={42} />
              <View className="min-w-[110px] flex-1 gap-1">
                <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Current {balanceLabel.toLowerCase()}</Text>
                <Text className="text-sm text-ink-600 dark:text-ink-400">{currentVerified ? account.currency : 'Currency unverified'}</Text>
              </View>
              {currentVerified ? <Money cents={current} currency={account.currency} size="xl" /> : null}
            </View>
            {unsafeChart ? (
              <Text className="text-sm text-ink-600 dark:text-ink-300">A recorded balance is too large to chart accurately. Check the dated snapshots.</Text>
            ) : latest ? (
              <FinancialChart
                series={chart}
                chartType="line"
                granularity="daily"
                label={balanceLabel + ' by snapshot'}
                headlineLabel={'Recorded ' + formatFullDate(latest.date)}
                headlineCents={latest.valueCents}
                currency={account.currency}
                height={chart.length === 1 ? 84 : 162}
                valuesHeadingLevel={3}
              />
            ) : <Text className="text-sm text-ink-600 dark:text-ink-400">{excludedCurrencies
              ? `No verified ${account.currency} balances are available for this chart.` : 'No balances have been recorded yet.'}</Text>}
            {latest && excludedCurrencies ? <Text className="text-sm text-ink-600 dark:text-ink-300">
              The chart shows verified {account.currency} balances. Other readings are listed below with their original dates.
            </Text> : null}
          </Card>

          {canManage ? (
            <View className={isLarge ? 'min-w-0 flex-1' : undefined}
              onLayout={(event) => {
                if (!revealEditor.current) return;
                revealEditor.current = false;
                if (!isLarge) scroll.current?.scrollTo({ y: event.nativeEvent.layout.y, animated: true });
              }}>
              <Card className="gap-3 p-4">
                <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Record a past balance</Text>
                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">Use dates before today. To update the current balance, open the account editor.</Text>
                {!today ? profile.isPaused ? <ErrorNotice message="Reconnect to check the household calendar." onRetry={() => void profile.refetch()} />
                  : profile.isError || (profile.isFetchedAfterMount && !profile.isFetching)
                    ? <ErrorNotice message="Could not verify the household calendar." onRetry={() => void profile.refetch()} />
                    : <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Checking household calendar…</Text> : null}
                {status ? <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-300">{status}</Text> : null}
                {editor ? (
                  <View className="gap-3">
                    {editor.original
                      ? <Text ref={page.target('replacement')} tabIndex={-1} className="text-sm text-ink-700 dark:text-ink-300">
                          {formatFullDate(editor.date)} already has a recorded balance. Saving replaces that value.
                        </Text>
                      : today ? <BillDateInput ref={dateInput} label="Snapshot date" returnKeyType="next" submitBehavior="submit"
                          onSubmitEditing={() => amountInput.current?.focus()} value={editor.date} today={today} min="1900-01-01"
                          max={addBillDays(today, -1)} editable={!busy}
                          onChange={(date) => { if (!busy) { setEditorError(null); setEditor({ ...editor, date }); } }} /> : null}
                    {editor.original ? <Money cents={editor.original.balanceCents * direction} currency={account.currency} size="sm" /> : null}
                    <Field ref={amountInput} selectTextOnFocus={!!editor.original} label={balanceLabel + ' (' + account.currency + ')'}
                      onSubmitEditing={editor.original ? undefined : saveEntry} submitBehavior="submit" returnKeyType="done" value={editor.amount}
                      onChangeText={(amount) => { setEditorError(null); setEditor({ ...editor, amount }); }} placeholder="0.00"
                      maxLength={24} keyboardType="numbers-and-punctuation" editable={!busy} />
                    <Text className="text-xs text-ink-600 dark:text-ink-400">
                      {account.is_asset ? 'Use a negative amount for an overdraft.' : 'Use a negative amount for a credit or overpayment.'}
                    </Text>
                    {editorError ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">{editorError}</Text> : null}
                    {unchangedNew ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">This balance is already recorded for that date.</Text> : null}
                    <Button label={editor.original ? 'Save correction' : sameDate ? 'Review correction' : 'Save snapshot'}
                      onPress={saveEntry} loading={save.isPending} disabled={!canEdit || busy || unchanged || unchangedNew} />
                    <Button label="Cancel" variant="ghost" disabled={busy} onPress={() => exit.confirmReset(() => { setEditor(null); save.reset(); })} />
                  </View>
                ) : !preview ? (
                  <View className="gap-2">
                    <Button ref={addButton} label="Add snapshot" onPress={() => startEditor(undefined, addButton.current)} disabled={!canEdit || busy} />
                    {canPickCsvFiles ? (
                      <>
                        <Button ref={fileButton} label="Choose balance-history CSV" variant="secondary" onPress={() => void chooseFile()}
                          disabled={!canEdit || save.isPending} loading={readingFile} />
                        <Text className="text-xs leading-4 text-ink-600 dark:text-ink-400">
                          Use Date, Balance, and Currency columns. Dates use YYYY-MM-DD. Enter positive amounts owed for debts.
                        </Text>
                      </>
                    ) : null}
                  </View>
                ) : null}
                {fileError ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">{fileError}</Text> : null}
                {save.error && !preview ? <ErrorNotice message={save.error.message} onRetry={(save.error as Error & { code?: string }).code === '40001'
                  ? () => exit.confirmReset(() => { void reloadHistory(); }) : undefined} /> : null}
              </Card>
            </View>
          ) : null}
        </View>

        {preview ? (
          <BalanceImportReview key={previewRevision} preview={preview} snapshots={snapshots} account={account}
            heading={page.target('file')} busy={busy} canEdit={canEdit} saving={save.isPending} error={save.error}
            save={saveChanges} reload={() => { void reloadHistory(); }}
            cancel={() => exit.confirmReset(() => { setPreview(null); save.reset(); })} />
        ) : null}

        <Card className="gap-2 p-4">
          <Text ref={snapshotsHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
            className="text-base font-semibold text-ink-900 dark:text-ink-50">Dated snapshots</Text>
          {snapshots.length === 0 ? (
            <Text className="text-sm text-ink-600 dark:text-ink-400">Recorded balances appear here by date.</Text>
          ) : snapshots.slice(0, listLimit).map((row) => (
            <View key={row.date} className="flex-row flex-wrap items-center gap-3 border-t border-ink-100 py-2 dark:border-ink-800">
              <Text ref={page.target(row.date)} tabIndex={-1} className="min-w-[110px] flex-1 text-sm font-medium text-ink-800 dark:text-ink-200">{formatFullDate(row.date)}</Text>
              <BalanceSnapshotValue row={row} isAsset={account.is_asset} />
              {canEdit && isHistoricalBalanceDate(row.date, today) && Number.isSafeInteger(row.balanceCents) ? (
                <Pressable onPress={(event) => {
                  const opener = event.currentTarget;
                  exit.confirmReset(() => startEditor(row, opener));
                }} disabled={busy} accessibilityRole="button"
                  accessibilityLabel={'Correct balance for ' + formatFullDate(row.date)}
                  className="min-h-11 justify-center rounded-lg px-2 focus-visible:ring-2 focus-visible:ring-mint-500">
                  <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">Correct</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {listLimit < snapshots.length ? (
            <Button label="Show older snapshots" variant="ghost" onPress={() => {
              page.request(snapshots[listLimit]!.date);
              setListLimit(listLimit + PAGE_SIZE);
            }} />
          ) : null}
        </Card>
      </ScrollView>
    </>
  );
}

export default function AccountHistoryRoute() {
  return <RequireAuth><AccountHistoryScreen /></RequireAuth>;
}
