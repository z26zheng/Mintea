import { useLayoutEffect, useRef, useState } from 'react';
import { AppState, Keyboard, Platform, Pressable, Text, View } from 'react-native';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigation, useRouter } from 'expo-router';
import {
  accountExportColumns, exportCurrencyCounts, exportTransactionReferences, exportTransactionRevisions, fetchAccountsForExport, fetchActiveAccountsForExport,
  fetchTransactionsForExport, isValidIsoDate, profileQuery, resolveRange, safeFileName, summarizeExportedTransactions,
  toCsv, toIsoDateInTimeZone, transactionExportColumns, verifyExportTransactionReferences, verifyExportTransactionRevisions,
  type AccountRow, type DateRange, type ExportTransactionRevision,
} from '@mintea/core';

import { AccountPicker } from '../../components/AccountPicker';
import { DateInput } from '../../components/DateInput';
import { RequireAuth } from '../../components/RequireAuth';
import { Button, Card, ErrorNotice, IconBadge, ModalHeader, Screen } from '../../components/ui';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { useAuth } from '../../lib/auth';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { watchBrowserFileHandoff } from '../../lib/fileHandoff';
import { canSaveFiles, saveTextFile } from '../../lib/saveFile';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { useDismiss } from '../../lib/useDismiss';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { useReportingDate } from '../../lib/useReportingDate';

type DataSet = 'transactions' | 'accounts';
type Period = 'all' | '1Y' | 'YTD' | '90D' | 'custom';
const periods: Array<{ value: Period; label: string }> = [
  { value: 'all', label: 'All dates' }, { value: '1Y', label: 'Last 12 months' },
  { value: 'YTD', label: 'This year' }, { value: '90D', label: 'Last 90 days' },
  { value: 'custom', label: 'Custom dates' },
];
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600';
const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function dateRange(period: Period, today: string | undefined, start: string, end: string): DateRange | undefined {
  if (period === 'all') return undefined;
  if (period === 'custom') return { start, end };
  if (!today) throw new Error('Could not load the reporting time zone.');
  if (period !== '90D') return resolveRange(period, { todayIso: today });
  const from = new Date(`${today}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 89);
  return { start: from.toISOString().slice(0, 10), end: today };
}

type ExportAccountAccess = Pick<AccountRow, 'id' | 'household_id' | 'owner_user_id' | 'visibility' | 'merged_into_account_id' | 'is_hidden' | 'name'>;
type PreparedExport = {
  filename: string;
  csv: string;
  count: number;
  accounts: ExportAccountAccess[];
  accountFilter: string | undefined;
  reader: { id: string | null; sessionScope: object; accessRevision: number | undefined };
  transactions?: { revisions: ExportTransactionRevision[]; references: ReturnType<typeof exportTransactionReferences> };
  scope: string;
  range: DateRange | undefined;
  currencies: [string, number][];
  hidden: number;
  activity?: { posted: number; pending: number; split: number };
};

function accountAccess({ id, household_id, owner_user_id, visibility, merged_into_account_id, is_hidden, name }: ExportAccountAccess): ExportAccountAccess {
  return { id, household_id, owner_user_id, visibility, merged_into_account_id, is_hidden, name };
}

function Export() {
  const { client, queryViewer, sessionScope, isCurrentSession } = useAuth();
  const router = useRouter();
  const navigation = useNavigation();
  const { monitor, revision: accessRevision } = useAccountAccess() ?? {};
  const reader = useRef({ id: queryViewer, sessionScope, accessRevision });
  reader.current = { id: queryViewer, sessionScope, accessRevision };
  const dismiss = useDismiss('/(tabs)/settings');
  const profile = useQuery({ ...profileQuery(client), enabled: canSaveFiles });
  const timeZone = profile.isSuccess ? profile.data?.timezone : undefined;
  const reportingDate = useReportingDate(timeZone ?? 'UTC');
  const chooserToday = timeZone ? reportingDate : undefined;
  const accounts = useQuery({
    queryKey: ['export-accounts'],
    queryFn: ({ signal }) => fetchActiveAccountsForExport(client, undefined, signal),
    enabled: canSaveFiles,
  });
  const householdId = profile.isSuccess && !profile.isPaused && !profile.isPlaceholderData && profile.data?.id === queryViewer
    ? profile.data.household_id : undefined;
  const accountChoices = householdId && accounts.isSuccess && !accounts.isPaused && !accounts.isPlaceholderData
    ? accounts.data : undefined;
  const accountQualifiers = useAccountDisambiguation(accountChoices, queryViewer ?? undefined, householdId);
  const [dataSet, setDataSet] = useState<DataSet>('transactions');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [pickingAccount, setPickingAccount] = useState(false);
  const [period, setPeriod] = useState<Period>('all');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [loaded, setLoaded] = useState(0);
  const [handingOff, setHandingOff] = useState(false);
  const [downloadCanceled, setDownloadCanceled] = useState(false);
  const { captureOrigin, request: requestPreviewFocus, target: previewFocusTarget, cancel: cancelPreviewFocus } = useInlineFocus<'preview'>();
  const activeRead = useRef<AbortController | null>(null);
  const fileHandoff = useRef<AbortSignal | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    const retire = () => {
      cancelPreviewFocus();
      const pending = activeRead.current;
      if (pending && fileHandoff.current !== pending.signal) pending.abort();
    };
    const stop = navigation.addListener('blur', () => {
      const pending = activeRead.current;
      if (!pending || fileHandoff.current === pending.signal) {
        cancelPreviewFocus();
        return;
      }
      // Detach both observers now. An offline or abort-ignoring read may
      // outlive this visit and must never block or repopulate the next one.
      resetPreview();
    });
    const appState = Platform.OS === 'web' ? null : AppState.addEventListener('change', (state) => {
      if (state !== 'active') retire();
    });
    return () => {
      mounted.current = false;
      retire();
      stop();
      appState?.remove();
    };
  }, [navigation, cancelPreviewFocus]);
  const account = accountChoices?.find(({ id }) => id === accountId);
  const accountScope = account ? `${accountChoiceLabel(account, accountQualifiers)} · ${account.currency}` : undefined;
  const custom = dataSet === 'transactions' && period === 'custom';
  const datesInvalid = custom && (!isValidIsoDate(start) || !isValidIsoDate(end) || start > end);
  const calendarRequired = dataSet === 'transactions' && period !== 'all' && !custom;
  const canPrepare = !datesInvalid && (!calendarRequired || !!timeZone) && (!accountId || !!account);

  function startRead() {
    const controller = new AbortController();
    activeRead.current = controller;
    return controller;
  }

  function finishRead(signal: AbortSignal) {
    if (activeRead.current?.signal !== signal) return;
    if (fileHandoff.current !== signal) activeRead.current.abort();
    activeRead.current = null;
    if (fileHandoff.current === signal) {
      fileHandoff.current = null;
      if (mounted.current) setHandingOff(false);
    }
  }

  const prepare = useMutation({
    meta: { shareChanges: false },
    mutationFn: async ({ signal }: { signal: AbortSignal; origin: Element | null }): Promise<PreparedExport> => {
      if (signal.aborted || activeRead.current?.signal !== signal) throw new Error('CSV preparation canceled.');
      const preparingReader = reader.current;
      const accountFilter = accountId ?? undefined;
      const today = timeZone ? toIsoDateInTimeZone(new Date(), timeZone) : undefined;
      const scope = accountScope ?? 'All accessible accounts';
      // Keep private account names out of filenames and share-sheet previews.
      const suffix = account ? '-single-account' : '';
      const filename = safeFileName(`mintea-${dataSet}${suffix}${today ? `-${today}` : ''}`, 'csv');
      if (dataSet === 'accounts') {
        const rows = await fetchAccountsForExport(client, accountId ?? undefined, signal);
        return {
          filename, count: rows.length, scope, range: undefined,
          accounts: rows.map(accountAccess), accountFilter, reader: preparingReader,
          csv: toCsv(rows, accountExportColumns()),
          currencies: exportCurrencyCounts(rows),
          hidden: rows.filter((row) => row.is_hidden).length,
        };
      }

      const range = dateRange(period, today, start, end);
      const rows = await fetchTransactionsForExport(client, {
        accountId: accountId ?? undefined, range, signal,
        onProgress: ({ loaded: count }) => { if (mounted.current && !signal.aborted) setLoaded(count); },
      });
      const { currencies, hidden, ...activity } = summarizeExportedTransactions(rows);
      const includedAccounts = new Map<string, ExportAccountAccess>();
      for (const row of rows) {
        if (!row.account) throw new Error('Account access changed. Prepare the CSV again.');
        includedAccounts.set(row.account_id, accountAccess(row.account));
      }
      return {
        filename, scope, range, count: rows.length, currencies, hidden, activity,
        accounts: [...includedAccounts.values()], accountFilter, reader: preparingReader,
        transactions: { revisions: exportTransactionRevisions(rows), references: exportTransactionReferences(rows) },
        csv: toCsv(rows, transactionExportColumns()),
      };
    },
    onSettled: (result, _error, { signal, origin }) => {
      if (result && activeRead.current?.signal === signal && !signal.aborted) requestPreviewFocus('preview', origin);
      finishRead(signal);
    },
    gcTime: 0,
  });
  const save = useMutation({
    networkMode: 'always',
    meta: { shareChanges: false },
    mutationFn: async ({ prepared, signal, stopWatchingBrowser }: {
      prepared: PreparedExport; signal: AbortSignal; stopWatchingBrowser?: () => void;
    }) => {
      let retired = false;
      const isCurrent = () => {
        if (retired) return false;
        const access = monitor?.getSnapshot();
        retired = !(mounted.current && activeRead.current?.signal === signal && !signal.aborted && navigation.isFocused() && isCurrentSession() &&
          prepared.reader.id === reader.current.id && prepared.reader.sessionScope === reader.current.sessionScope &&
          prepared.reader.accessRevision === reader.current.accessRevision &&
          (!access || (access.status === 'ready' && access.revision === accessRevision)));
        return !retired;
      };
      if (!prepared.reader.id || prepared.reader.id !== reader.current.id || prepared.reader.sessionScope !== reader.current.sessionScope) {
        throw new Error('Sign-in changed. Prepare the CSV again.');
      }
      if (!isCurrent()) return false;
      return saveTextFile(prepared.filename, prepared.csv, 'text/csv', isCurrent, async (verificationSignal) => {
        const verificationFailed = () => {
          throw new Error('Could not verify account access. Prepare the CSV again.');
        };
        const details = prepared.transactions === undefined
          ? await fetchAccountsForExport(client, prepared.accountFilter, verificationSignal).catch(verificationFailed)
          : undefined;
        const current = details ?? await fetchActiveAccountsForExport(client, prepared.accountFilter, verificationSignal).catch(verificationFailed);
        if (verificationSignal.aborted || !isCurrent()) return;
        const currentAccounts = new Map(current.map((row) => [row.id, accountAccess(row)]));
        // Account balances and institution names can change independently of permission or ledger revisions.
        if (prepared.accounts.some((row) => JSON.stringify(currentAccounts.get(row.id)) !== JSON.stringify(row)) ||
            (details && toCsv(details, accountExportColumns()) !== prepared.csv)) {
          throw new Error('Account details or access changed. Prepare the CSV again.');
        }
        if (prepared.transactions) {
          const { revisions, references } = prepared.transactions;
          await Promise.all([
            verifyExportTransactionRevisions(client, revisions, verificationSignal),
            verifyExportTransactionReferences(client, references, verificationSignal),
          ]);
        }
      }, { signal, timeoutMs: 30_000, onHandoff() {
        stopWatchingBrowser?.();
        fileHandoff.current = signal;
        setHandingOff(true);
      } }).catch((error) => {
        if (signal.aborted) return false;
        throw error;
      });
    },
    onSettled: (result, _error, { signal, stopWatchingBrowser }) => {
      stopWatchingBrowser?.();
      if (result === false && mounted.current && activeRead.current?.signal === signal) setDownloadCanceled(true);
      finishRead(signal);
    },
    gcTime: 0,
  });
  const busy = prepare.isPending || save.isPending;
  const downloadSignal = save.variables?.signal;
  const preview = prepare.data && prepare.data.reader.id === queryViewer && prepare.data.reader.sessionScope === sessionScope &&
    prepare.data.reader.accessRevision === accessRevision
    ? prepare.data : undefined;

  function resetPreview() {
    cancelPreviewFocus();
    activeRead.current?.abort();
    activeRead.current = null;
    prepare.reset();
    save.reset();
    setDownloadCanceled(false);
    setLoaded(0);
  }

  function previewFile() {
    if (activeRead.current || !canPrepare) return;
    const origin = captureOrigin();
    if (Platform.OS !== 'web') Keyboard.dismiss();
    save.reset();
    setDownloadCanceled(false);
    setLoaded(0);
    prepare.mutate({ signal: startRead().signal, origin });
  }

  function download() {
    if (activeRead.current || !preview) return;
    setDownloadCanceled(false);
    const controller = startRead();
    const stopWatchingBrowser = Platform.OS === 'web' ? watchBrowserFileHandoff(controller) : undefined;
    save.mutate({ prepared: preview, signal: controller.signal, stopWatchingBrowser });
  }

  function cancelDownload(signal: AbortSignal) {
    if (activeRead.current?.signal !== signal || fileHandoff.current === signal) return;
    finishRead(signal);
    save.reset();
    setDownloadCanceled(true);
  }

  return (
    <Screen scroll="form" maxWidth="5xl" header={<ModalHeader title="Export data" onClose={dismiss} />}>
      <View className="gap-4 px-4 pb-8 pt-5 md:px-7">
        {!canSaveFiles ? (
          <Card className="p-5">
            <Text className="text-lg font-semibold text-ink-900 dark:text-ink-50">Open Mintea on the web</Text>
            <Text className={`mt-2 ${muted}`}>The web app can download accounts and transactions as CSV.</Text>
          </Card>
        ) : (
          <>
            <Card className="flex-row flex-wrap items-center gap-3 rounded-[22px] p-4">
              <IconBadge name="archive-outline" size={40} />
              <View className="min-w-[144px] flex-1">
                <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">Portable archive</Text>
                <Text className={muted}>Save a structured JSON copy of your current household data.</Text>
              </View>
              <Button label="Open data archive" variant="secondary" disabled={busy} onPress={() => router.push('/export/archive')} />
            </Card>
            <View accessibilityRole="radiogroup" accessibilityLabel="Records to export" className="gap-3 sm:flex-row"
              {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
              {(['transactions', 'accounts'] as const).map((option) => {
                const selected = option === dataSet;
                return (
                  <Pressable key={option} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: busy }} aria-checked={selected} disabled={busy}
                    tabIndex={Platform.OS === 'web' ? (!busy && selected ? 0 : -1) : undefined}
                    onPress={() => { setDataSet(option); resetPreview(); }}
                    className={`min-w-0 flex-row items-center gap-3 rounded-2xl border p-4 sm:flex-1 ${focus} ${selected ? 'border-mint-700 bg-mint-50 dark:border-mint-300 dark:bg-mint-950' : 'border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900'}`}>
                    <IconBadge name={option === 'transactions' ? 'swap-horizontal-outline' : 'wallet-outline'} size={38} />
                    <View className="min-w-0 flex-1">
                      <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">{option === 'transactions' ? 'Transactions' : 'Accounts'}</Text>
                      <Text className={muted}>{option === 'transactions' ? 'Activity, categories, tags, and notes' : 'Account details and current balances'}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>

            <View className="gap-4 lg:flex-row lg:items-start">
              <Card className="min-w-0 gap-4 p-5 lg:flex-1">
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Accounts</Text>
                  <Text className={`${muted} web:[overflow-wrap:anywhere]`}>{accountScope ?? (accountId ? 'Selected account unavailable' : 'All accessible accounts')}</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button label={accountId ? 'Change account' : 'Choose one account'} variant="secondary"
                      disabled={busy || !accountChoices?.length} onPress={() => setPickingAccount(true)} />
                    {accountId ? <Button label="Use all accounts" variant="ghost" disabled={busy}
                      onPress={() => { setAccountId(null); resetPreview(); }} /> : null}
                  </View>
                  {accounts.isError ? <ErrorNotice message="Could not load the account list." onRetry={() => accounts.refetch()} /> : null}
                  {accounts.data?.length && !householdId ? (profile.isError || profile.isPaused
                    ? <ErrorNotice message="Could not verify the household for individual account selection." onRetry={() => profile.refetch()} />
                    : <Text accessibilityLiveRegion="polite" className={muted}>Checking the household for account selection…</Text>) : null}
                </View>
                {dataSet === 'transactions' ? (
                  <View className="gap-3 border-t border-ink-100 pt-4 dark:border-ink-800">
                    <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Transaction dates</Text>
                    <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel="Transaction dates"
                      {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
                      {periods.map(({ value, label }) => (
                        <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: period === value, disabled: busy }} aria-checked={period === value} disabled={busy}
                          tabIndex={Platform.OS === 'web' ? (!busy && period === value ? 0 : -1) : undefined}
                          onPress={() => { setPeriod(value); resetPreview(); }}
                          className={`min-h-11 justify-center rounded-xl border px-3 ${focus} ${period === value ? 'border-mint-700 bg-mint-50 dark:border-mint-300 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                        </Pressable>
                      ))}
                    </View>
                    {custom ? (
                      <View className="gap-3">
                        <DateInput label="Start date" value={start} editable={!busy} today={chooserToday}
                          max={end} onChange={(value) => { setStart(value); resetPreview(); }} />
                        <DateInput label="End date" value={end} editable={!busy} today={chooserToday}
                          min={start} onChange={(value) => { setEnd(value); resetPreview(); }} />
                      </View>
                    ) : null}
                    {datesInvalid ? <Text className={muted}>Enter both dates as YYYY-MM-DD, with the start on or before the end.</Text> : null}
                    {calendarRequired && !timeZone ? (profile.isError || profile.isPaused
                      ? <ErrorNotice message="Could not load the reporting time zone." onRetry={() => profile.refetch()} />
                      : <Text accessibilityLiveRegion="polite" className={muted}>Loading the reporting time zone…</Text>) : null}
                  </View>
                ) : null}
                {preview ? null : <Button label="Preview CSV" onPress={previewFile} loading={prepare.isPending} disabled={!canPrepare || busy} />}
                {prepare.isPending ? <Button label="Cancel CSV preparation" variant="ghost" onPress={resetPreview} /> : null}
                {prepare.isError ? <ErrorNotice message={prepare.error.message} /> : null}
                {prepare.isPending && loaded > 0 ? <Text accessibilityLiveRegion="polite" className={muted}>Read {loaded.toLocaleString()} rows…</Text> : null}
              </Card>

              <Card className="min-w-0 gap-3 p-5 lg:flex-1">
                <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">CSV contents</Text>
                {dataSet === 'transactions' ? (
                  <Text className={muted}>Includes accessible posted and pending transactions, hidden rows, and split allocations. Use Ledger amount with Currency to total the file without counting splits twice.</Text>
                ) : (
                  <Text className={muted}>Includes active accounts you can access, including accounts hidden from your account list.</Text>
                )}
                {preview ? (
                  <>
                    <View accessibilityLiveRegion="polite" className="gap-2 rounded-xl bg-mint-50 p-4 dark:bg-mint-950">
                      <Text ref={previewFocusTarget('preview')} tabIndex={Platform.OS === 'web' ? -1 : undefined}
                        accessible accessibilityRole="header" aria-level={3} className="text-2xl font-semibold text-ink-900 dark:text-ink-50">
                        {preview.count.toLocaleString()} CSV {preview.count === 1 ? 'row' : 'rows'}
                      </Text>
                      <Text className={`${muted} web:[overflow-wrap:anywhere]`}>{preview.scope}</Text>
                      {preview.activity ? <Text className={muted}>{preview.range ? `${preview.range.start} through ${preview.range.end}` : 'All transaction dates'}</Text> : null}
                      {preview.activity && preview.count > 0 ? (
                        <Text className={muted}>{preview.activity.posted.toLocaleString()} posted · {preview.activity.pending.toLocaleString()} pending · {preview.activity.split.toLocaleString()} split allocations</Text>
                      ) : null}
                      {preview.hidden > 0 ? <Text className={muted}>{preview.hidden.toLocaleString()} of these rows are hidden in Mintea.</Text> : null}
                      {preview.currencies.length > 0 ? (
                        <View className="flex-row flex-wrap gap-2">
                          {preview.currencies.map(([currency, count]) => (
                            <Text key={currency} className="rounded-lg bg-white px-2 py-1 text-xs font-semibold text-ink-800 dark:bg-ink-900 dark:text-ink-200">
                              {currency} · {count.toLocaleString()}
                            </Text>
                          ))}
                        </View>
                      ) : <Text className={muted}>No matching records. The CSV contains only column headings.</Text>}
                    </View>
                    <Text className={muted}>This unencrypted CSV may include sensitive financial details. Choose a private destination.</Text>
                    <View className="flex-row flex-wrap gap-2">
                      <Button label={Platform.OS === 'web' ? 'Download CSV' : 'Save or share CSV'} onPress={download} loading={save.isPending} disabled={busy} />
                      <Button label="Refresh preview" variant="ghost" onPress={previewFile} disabled={busy} />
                      {save.isPending && !handingOff && downloadSignal ? (
                        <Button label="Cancel CSV export" variant="secondary" onPress={() => cancelDownload(downloadSignal)} />
                      ) : null}
                    </View>
                    {downloadCanceled ? <Text accessibilityLiveRegion="polite" className={muted}>CSV export canceled. Your preview is still available.</Text> : null}
                    {save.isError ? <ErrorNotice message={save.error.message} /> : null}
                    {save.data ? <Text accessibilityLiveRegion="polite" className="text-sm font-semibold text-mint-800 dark:text-mint-300">{Platform.OS === 'web' ? 'CSV export requested.' : 'Share sheet closed. If you saved a copy, look for it at the destination you chose.'}</Text> : null}
                  </>
                ) : null}
              </Card>
            </View>
          </>
        )}
      </View>
      {canSaveFiles ? <AccountPicker
        visible={pickingAccount && !!accountChoices?.length}
        accounts={accountChoices ?? []}
        qualifiers={accountQualifiers}
        selectedId={accountId}
        subtitle="Export only records from this account"
        onClose={() => setPickingAccount(false)}
        onSelect={(chosen) => { setAccountId(chosen.id); resetPreview(); }}
      /> : null}
    </Screen>
  );
}

export default function ExportRoute() {
  return <RequireAuth><Export /></RequireAuth>;
}
