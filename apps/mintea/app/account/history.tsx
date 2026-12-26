import { useReportingDate } from '../../lib/useReportingDate';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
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
  previewBalanceHistoryCsv,
  profileQuery,
  saveManualBalanceHistory,
  type AccountRow,
  type BalanceHistoryChange,
  type BalanceSnapshot,
  type CsvAmountFormat,
  type CsvNumberChoice,
} from '@mintea/core';

import { BalanceHistoryExport } from '../../components/accounts/BalanceHistoryExport';
import { BalanceHistorySummary } from '../../components/accounts/BalanceHistorySummary';
import {
  BalanceImportReview, initialBalanceReviewControls, type BalanceReviewControls, type CsvPreview,
} from '../../components/accounts/BalanceImportReview';
import { BalanceDateComparison } from '../../components/accounts/BalanceDateComparison';
import { BalanceSnapshotValue } from '../../components/accounts/BalanceSnapshotValue';
import { BillDateInput } from '../../components/BillDateInput';
import { CsvNumberFormat } from '../../components/CsvNumberFormat';
import { RequireAuth } from '../../components/RequireAuth';
import { Button, Card, EmptyState, ErrorNotice, Field, Loading, ModalHeader, Screen } from '../../components/ui';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { useAuth } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { focusReturnedControl, type FocusTargets } from '../../lib/modalRouteFocus';
import { canPickCsvFiles, pickCsvFile, type PickedCsvFile } from '../../lib/pickCsvFile';
import { useDraftExit } from '../../components/useDraftExit';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { normalizeOpeningBalance } from '../../lib/manualAccountEntry';
import { useConfirmedAccountQualifiers, type AccountLabelQuery } from '../../lib/useAccountDisambiguation';
import { useDismiss } from '../../lib/useDismiss';
import { useMotionAllowed } from '../../lib/useMotionAllowed';

const PAGE_SIZE = 20;

type Editor = { date: string; amount: string; original?: BalanceSnapshot };
type PendingFile = { file: PickedCsvFile; sample: CsvNumberChoice; format?: CsvAmountFormat };
type CsvDraft = CsvPreview & { controls: BalanceReviewControls };

function originalInput(original: BalanceSnapshot, account: AccountRow) {
  return original.currency && original.currency !== account.currency
    ? '' : manualAccountAmountInput(original.balanceCents, account.is_asset);
}

function AccountHistoryScreen() {
  const { id, add } = useLocalSearchParams<{ id?: string; add?: string }>();
  const { client, session } = useAuth();
  const dismiss = useDismiss('/(tabs)/accounts');
  const accountList = useQuery({ ...accountsQuery(client), refetchOnMount: 'always' });
  const account = typeof id === 'string' ? accountList.data?.find((entry) => entry.id === id) : undefined;
  const accountError = accountList.isPaused ? 'Reconnect to check this account.'
    : accountList.isError ? 'Could not load this account.' : null;
  const retryAccount = () => { void accountList.refetch(); };

  return (
    <Screen maxWidth="5xl">
      {account && session ? (
        <AccountHistory key={JSON.stringify([session.user.id, account.household_id, account.id, account.owner_user_id, account.currency, account.is_asset])}
          account={account} accountList={accountList} viewerId={session.user.id} startAdd={add === '1'}
          accountError={accountError} retryAccount={retryAccount} />
      ) : (
        <>
          <ModalHeader title="Balance history" headingLevel={1} onClose={dismiss} />
          {accountError ? <ErrorNotice message={accountError} onRetry={retryAccount} /> :
            accountList.isPending ? <Loading label="Loading account" /> :
              <EmptyState icon="wallet-outline" title="Account unavailable" message="Choose an available account from Accounts." />}
        </>
      )}
    </Screen>
  );
}

function AccountHistory({ account, accountList, viewerId, startAdd, accountError, retryAccount }: {
  account: AccountRow; accountList: AccountLabelQuery<readonly AccountRow[]>; viewerId: string; startAdd: boolean;
  accountError: string | null; retryAccount: () => void;
}) {
  const { client } = useAuth();
  const focused = useIsFocused();
  const { isLarge } = useBreakpoint();
  const queryClient = useQueryClient();
  const dismiss = useDismiss('/(tabs)/accounts');
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const editorPanel = useRef<View>(null);
  const motionAllowed = useMotionAllowed();
  const latestMotionAllowed = useRef(motionAllowed);
  useLayoutEffect(() => { latestMotionAllowed.current = motionAllowed; }, [motionAllowed]);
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
  const accountQualifiers = useConfirmedAccountQualifiers(accountList, profile, viewerId);
  const timezone = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused &&
    profile.data.id === viewerId && profile.data.household_id === account.household_id ? profile.data.timezone : undefined;
  const householdDay = useReportingDate(timezone ?? 'UTC');
  const today = timezone ? householdDay : '';
  const canManage = account.owner_user_id === viewerId && account.is_manual && !account.plaid_item_id && !account.plaid_account_id
    && !account.is_hidden && !account.merged_into_account_id && !account.deleted_at
    && account.type !== 'real_estate' && isManualAccountCurrency(account.currency);
  const direction = account.is_asset ? 1 : -1;
  const balanceLabel = account.is_asset ? 'Balance' : 'Amount owed';

  const [listLimit, setListLimit] = useState(PAGE_SIZE);
  const [editor, setEditor] = useState<Editor | null>(() => startAdd && canManage ? { date: '', amount: '' } : null);
  const [editorError, setEditorError] = useState<string | null>(null);
  // Keep the file and its selections together when a refresh hides the review.
  const [preview, setPreview] = useState<CsvDraft | null>(null);
  const [pendingFile, setPendingFile] = useState<PendingFile | null>(null);
  const [previewRevision, setPreviewRevision] = useState(0);
  const [reloading, setReloading] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const snapshots = history.data ?? [];
  const { from, to } = useLocalSearchParams<{ from?: string; to?: string }>();
  const entered = editor ? parseManualAccountAmount(normalizeOpeningBalance(editor.amount)) : null;
  const currencyChange = !!editor?.original && editor.original.currency !== account.currency;
  const unchanged = !!editor?.original && !currencyChange && entered === editor.original.balanceCents * direction;
  const sameDate = editor && !editor.original ? snapshots.find((row) => row.date === editor.date) : undefined;
  const unchangedNew = !!sameDate && sameDate.currency === account.currency && entered === sameDate.balanceCents * direction;

  const canEdit = canManage && !accountError && Boolean(today) && history.isSuccess && !history.isPaused && !history.isFetching;
  const exportVerified = focused && profile.data?.id === viewerId && profile.data.household_id === account.household_id &&
    [accountList, history, profile].every((query) =>
      query.isSuccess && query.isFetchedAfterMount && !query.isPaused && !query.isFetching && !query.isPlaceholderData);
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
    dirty: Boolean(preview || pendingFile || (editor && (editor.original
      ? editor.amount !== originalInput(editor.original, account) && !unchanged
      : editor.date || editor.amount))),
    busy, dismiss,
    message: preview || pendingFile ? 'The file preview will close. No balances will be imported.' : 'Your unsaved snapshot will be cleared.',
    onSave: editor && canEdit && !currencyChange ? saveEntry : undefined,
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || editor || preview || pendingFile || busy || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!focused) return;
    const frame = requestAnimationFrame(() => { focusReturnedControl(target); });
    return () => cancelAnimationFrame(frame);
  }, [busy, editor, focused, preview, pendingFile]);

  function startEditor(original?: BalanceSnapshot, opener?: unknown) {
    if (!canEdit || requestInFlight.current || readingFile) return;
    if (Platform.OS === 'web') {
      returnFocus.current = {
        opener,
        fallback: () => original ? snapshotsHeading.current : addButton.current ?? snapshotsHeading.current,
      };
    }
    setPreview(null);
    setPendingFile(null);
    setEditorError(null);
    setFileError(null);
    setStatus(null);
    save.reset();
    setEditor(original ? {
      original, date: original.date, amount: originalInput(original, account),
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
    if (expected && !Number.isSafeInteger(expected.balanceCents)) {
      setEditorError('The saved balance is outside the range supported for corrections.');
      return;
    }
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
      currency: account.currency,
      expectedBalanceCents: expected?.balanceCents ?? null,
      expectedCurrency: expected?.currency ?? null,
    }]);
  }

  async function chooseFile(pending?: PendingFile) {
    if (!canEdit || busy || requestInFlight.current) return;
    if (!pending && Platform.OS === 'web') {
      returnFocus.current = { opener: fileButton.current, fallback: () => fileButton.current ?? snapshotsHeading.current };
    }
    const origin = page.captureOrigin();
    setReadingFile(true);
    setFileError(null);
    setStatus(null);
    save.reset();
    try {
      const picked = pending?.file ?? await pickCsvFile();
      if (!picked) return;
      const latest = csvContext.current;
      if (!latest.canEdit) throw new Error('Could not verify the calendar and balance history. Try the file again after refreshing.');
      const incoming = previewBalanceHistoryCsv(picked.text, account, latest.today, pending?.format);
      if (incoming.choice) {
        page.request('format', origin);
        setPendingFile({ file: picked, sample: incoming.choice });
        return;
      }
      page.request('file', origin);
      setPendingFile(null);
      openPreview(picked.name, prepareBalanceHistoryChanges(incoming.snapshots, latest.snapshots));
    } catch (error) {
      page.cancel();
      setFileError(error instanceof Error ? error.message : 'Could not read the CSV.');
    } finally {
      setReadingFile(false);
    }
  }

  function openPreview(file: string, changes: BalanceHistoryChange[]) {
    setPreview({ file, changes, controls: initialBalanceReviewControls() });
    setPreviewRevision((revision) => revision + 1);
  }

  async function reloadHistory() {
    if (busy) return;
    setReloading(true);
    const refreshed = await history.refetch();
    setReloading(false);
    if (!refreshed.isSuccess || refreshed.isPaused) return;
    if (preview) {
      page.request('file');
      openPreview(preview.file, prepareBalanceHistoryChanges(preview.changes, refreshed.data));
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
      <ModalHeader title="Balance history" headingLevel={1} subtitle={accountError ? undefined : accountChoiceLabel(account, accountQualifiers)}
        onClose={exit.close} closeDisabled={busy} />
      {exit.confirmation}
    </>
  );
  if (accountError) return <>{header}<ErrorNotice message={accountError} onRetry={retryAccount} /></>;
  if (history.isPaused) return <>{header}<ErrorNotice message="Reconnect to check this balance history." onRetry={() => void history.refetch()} /></>;
  if (history.isPending) return <>{header}<Loading label="Loading balance history" /></>;
  if (history.isError) return <>{header}<ErrorNotice message="Could not verify this account and its balance history. Refresh to check again."
    onRetry={async () => {
      const accounts = await queryClient.fetchQuery({ ...accountsQuery(client), staleTime: 0 }).catch(() => null);
      if (accounts?.some((current) => current.id === account.id && current.updated_at === account.updated_at)) {
        await history.refetch();
      }
    }} /></>;

  return (
    <>
      {header}
      <ScrollView ref={scroll} innerViewRef={scrollContent as RefObject<View>} keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4 pb-16"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        {today && (snapshots.length || (from && to)) ? (
          <BalanceDateComparison key={JSON.stringify([account.id, from, to])} account={account} today={today}
            snapshots={snapshots} from={from} to={to} canEdit={canEdit} busy={busy} checking={history.isFetching}
            correct={(source, opener) => exit.confirmReset(() => startEditor(source, opener))} />
        ) : null}
        <View className={isLarge ? 'flex-row items-start gap-4' : 'gap-4'}>
          <Card className={'gap-4 p-4 ' + (isLarge ? 'min-w-0 flex-[1.4]' : '')}>
            <BalanceHistorySummary account={account} snapshots={snapshots} />
          </Card>

          {canManage ? (
            <View ref={editor ? editorPanel : undefined} collapsable={false} className={isLarge ? 'min-w-0 flex-1' : undefined}
              onLayout={() => {
                const target = editorPanel.current;
                // React Native Web exposes the content through this getter.
                const content = Platform.OS === 'web' ? scroll.current?.getInnerViewNode() as View | undefined : scrollContent.current;
                if (!editor || !revealEditor.current || !target || !content) return;
                revealEditor.current = false;
                if (!isLarge) target.measureLayout(content, (_x, y) => {
                  if (editorPanel.current === target && !revealEditor.current) {
                    scroll.current?.scrollTo({ y, animated: latestMotionAllowed.current });
                  }
                });
              }}>
              <Card className="gap-3 p-4">
                <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Record a past balance</Text>
                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                  Use dates before today. Open the account editor to update today’s balance or confirm a cash or card balance.
                </Text>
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
                    {editor.original ? <BalanceSnapshotValue row={editor.original} isAsset={account.is_asset} /> : null}
                    {currencyChange ? (
                      <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                        Check your statement before confirming this amount in {account.currency}. Mintea will update the saved currency without converting the amount.
                      </Text>
                    ) : null}
                    <Field ref={amountInput} selectTextOnFocus={!!editor.original} label={balanceLabel + ' (' + account.currency + ')'}
                      onSubmitEditing={editor.original ? undefined : saveEntry} submitBehavior="submit" returnKeyType="done" value={editor.amount}
                      onChangeText={(amount) => { setEditorError(null); setEditor({ ...editor, amount }); }} placeholder="0.00"
                      maxLength={24} keyboardType="numbers-and-punctuation" editable={!busy} />
                    <Text className="text-xs text-ink-600 dark:text-ink-400">
                      {account.is_asset ? 'Use a negative amount for an overdraft.' : 'Use a negative amount for a credit or overpayment.'}
                    </Text>
                    {editorError ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">{editorError}</Text> : null}
                    {unchangedNew ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">This balance is already recorded for that date.</Text> : null}
                    <Button label={currencyChange ? 'Confirm balance in ' + account.currency : editor.original ? 'Save correction' : sameDate ? 'Review correction' : 'Save snapshot'}
                      onPress={saveEntry} loading={save.isPending} disabled={!canEdit || busy || unchanged || unchangedNew || (currencyChange && entered === null)} />
                    <Button label="Cancel" variant="ghost" disabled={busy} onPress={() => exit.confirmReset(() => { setEditor(null); save.reset(); })} />
                  </View>
                ) : pendingFile ? (
                  <View className="gap-3">
                    <Text ref={page.target('format')} tabIndex={-1} accessibilityRole="header" aria-level={3}
                      className="text-base font-semibold text-ink-900 dark:text-ink-50">Check the number format</Text>
                    <Text selectable className="text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{pendingFile.file.name}</Text>
                    <CsvNumberFormat sample={pendingFile.sample} selected={pendingFile.format} disabled={busy}
                      onChange={(format) => { setPendingFile({ ...pendingFile, format }); setFileError(null); }} />
                    <Button label="Review snapshots" onPress={() => void chooseFile(pendingFile)}
                      disabled={busy || !pendingFile.format || !canEdit} />
                    <Button label="Cancel" variant="ghost" disabled={busy}
                      onPress={() => exit.confirmReset(() => { setPendingFile(null); setFileError(null); })} />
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

        {preview && canManage && today ? (
          <BalanceImportReview key={previewRevision} preview={preview} snapshots={snapshots} account={account}
            controls={preview.controls} updateControls={(update) => setPreview((current) => current?.changes === preview.changes
              ? { ...current, controls: update(current.controls) } : current)}
            heading={page.target('file')} busy={busy} canEdit={canEdit} saving={save.isPending} error={save.error}
            save={saveChanges} reload={() => { void reloadHistory(); }}
            cancel={() => exit.confirmReset(() => { setPreview(null); save.reset(); })} />
        ) : null}

        <Card className="gap-2 p-4">
          <Text ref={snapshotsHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
            className="text-base font-semibold text-ink-900 dark:text-ink-50">Dated snapshots</Text>
          <BalanceHistoryExport account={account} viewerId={viewerId} snapshots={snapshots} verified={exportVerified && !busy}
            refresh={() => { retryAccount(); void profile.refetch(); void history.refetch(); }} />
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
