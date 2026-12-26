import { useCallback, useRef, useState } from 'react';
import { AppState, Platform, Pressable, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { safeFileName, toIsoDateInTimeZone } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { ARCHIVE_EXCLUSIONS, ARCHIVE_LIMIT } from '../../lib/archive';
import { prepareArchive, verifyArchiveBeforeSave } from '../../lib/archiveQueries';
import { FileVerificationTimeout, watchBrowserFileHandoff } from '../../lib/fileHandoff';
import { saveTextFile } from '../../lib/saveFile';
import { usePlanningWorkspace } from '../../lib/usePlanningWorkspace';
import { Badge, Button, Card, ErrorNotice, IconBadge } from '../ui';

type Prepared = Awaited<ReturnType<typeof prepareArchive>>;
const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';

function PreviewCounts({ preview }: { preview: Prepared }) {
  const data = preview.archive.data;
  const counts = [
    ['Accounts', data.accounts.length],
    ['Your account sharing changes', data.account_sharing_history.changes.length],
    ['Balance snapshots', data.balance_history.length],
    ['Transactions and splits', data.transactions.length],
    ['Receipt details', data.receipts.length],
    ['Bank correction summaries', data.bank_activity_reviews.length],
    ['Family attributions', data.family_attributions.length],
    ['Categories, tags, and merchants', data.categories.length + data.tags.length + data.merchants.length],
    ['Manual investments', data.investment_holdings.length],
    ['Dated investment prices', data.investment_holding_prices.length],
    ['Your open purchase lots', data.investment_open_lots.length],
    ['Your recorded investment sales', data.investment_disposals.length],
    ['Investment cash-flow totals', data.investment_cash_flows.length],
    ['Synced savings goals', data.savings_goals.length],
    ['Recorded savings additions', data.savings_contributions.length],
    ['Recurring contribution plans', data.savings_contribution_plans.length],
    ['Resolved contribution due dates', data.savings_contribution_plan_entries.length],
    ['Savings transfer receipts', data.savings_transfer_receipts.length],
    ['Family savings goals', data.family_savings_goals.length],
    ['Shared additions', data.family_savings_contributions.length],
    ['Saved reports', data.saved_reports.length],
    ['Saved Activity searches', data.activity_saved_searches.length],
    ['Bill plans and date overrides', data.bill_plans.length + data.bill_occurrences.length],
    ['Budget limits and targets', data.budget_category_plans.length + data.budget_month_caps.length + data.budget_irregular_targets.length],
    ['Your private funding checks', data.budget_irregular_funding_checks.length],
    ['Private tag plans', data.budget_tag_plans.length],
    ['Account-specific rules', data.account_rules.length],
    ['Alert preferences', data.preferences.notifications.length],
    ['Local goals and kept scenarios', data.local_plan.goals.length + data.local_plan.scenarios.length],
  ] as const;
  const shared = data.accounts.filter((row) => row.visibility === 'family').length;
  return (
    <>
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className={heading}>Archive preview</Text>
        <Text className={muted}>{shared.toLocaleString()} Family-visible and {(data.accounts.length - shared).toLocaleString()} of your Private accounts · all recorded dates</Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {counts.map(([label, count]) => (
          <View key={label} className="min-w-[112px] flex-1 grow rounded-xl bg-ink-50 p-3 dark:bg-ink-950 sm:basis-[30%]">
            <Text className="text-lg font-semibold tabular-nums text-ink-900 dark:text-ink-50">{count.toLocaleString()}</Text>
            <Text className="mt-0.5 text-xs leading-4 text-ink-600 dark:text-ink-300">{label}</Text>
          </View>
        ))}
      </View>
      {data.family_attributions.length ? (
        <Text className={muted}>Family attributions distinguish you from other members. Numbers identify other members only within this file.</Text>
      ) : null}
      {data.family_savings_goals.length ? (
        <Text className={muted}>Family goals include currently shared contributions. Your entries are marked. The file omits participant names.</Text>
      ) : null}
      {data.savings_contributions.length ? <Text className={muted}>Recorded additions exclude starting balances and manual adjustments.</Text> : null}
    </>
  );
}

export function ArchiveExport({ readerId }: { readerId: string }) {
  const { client, session, sessionScope, isCurrentSession } = useAuth();
  const { monitor, revision: accessRevision } = useAccountAccess() ?? {};
  const workspace = usePlanningWorkspace();
  const navigation = useNavigation();
  const [prepared, setPreview] = useState<Prepared | null>(null);
  const [approved, setApproved] = useState(false);
  const [operation, setOperation] = useState<'prepare' | 'save' | 'handoff' | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const fileHandoff = useRef<AbortController | null>(null);
  const preparedScope = useRef<{ sessionScope: object; accessRevision: number | undefined } | null>(null);
  const currentScope = useRef({ sessionScope, accessRevision });
  currentScope.current = { sessionScope, accessRevision };
  const preview = preparedScope.current?.sessionScope === sessionScope && preparedScope.current?.accessRevision === accessRevision ? prepared : null;
  const saving = operation === 'save' || operation === 'handoff';
  useFocusEffect(useCallback(() => {
    const retire = () => {
      if (active.current !== fileHandoff.current) active.current?.abort();
    };
    const appState = Platform.OS === 'web' ? null : AppState.addEventListener('change', (state) => {
      if (state !== 'active') retire();
    });
    return () => {
      retire();
      appState?.remove();
      active.current = null;
      fileHandoff.current = null;
      setPreview(null);
      preparedScope.current = null;
      setApproved(false);
      setOperation(null);
      setProgress(0);
      setError(null);
      setNotice(null);
    };
  }, []));

  function begin(next: 'prepare' | 'save') {
    if (active.current) return null;
    const controller = new AbortController();
    active.current = controller;
    setError(null);
    setNotice(null);
    setOperation(next);
    return controller;
  }

  function finish(controller: AbortController) {
    if (active.current !== controller) return;
    active.current = null;
    fileHandoff.current = null;
    setOperation(null);
  }

  async function prepare() {
    if (!workspace.data || workspace.error || readerId !== session?.user.id) return;
    const controller = begin('prepare');
    if (!controller) return;
    setApproved(false);
    setPreview(null);
    setProgress(0);
    try {
      const next = await prepareArchive(client, {
        readerId, localGoals: workspace.localGoals, scenarios: workspace.data.scenarios, signal: controller.signal,
        storage: Platform.OS === 'web' ? 'current_web_session'
          : workspace.data.remember ? 'secure_device_storage' : 'current_app_session',
        onProgress: (count) => { if (active.current === controller) setProgress(count); },
      });
      if (active.current === controller && !controller.signal.aborted && currentScope.current.sessionScope === sessionScope &&
          currentScope.current.accessRevision === accessRevision) {
        preparedScope.current = { sessionScope, accessRevision };
        setPreview(next);
      }
    } catch (caught) {
      if (active.current === controller && !controller.signal.aborted) {
        setError(caught instanceof Error ? caught.message : 'Could not prepare the archive.');
      }
    } finally {
      if (active.current === controller && controller.signal.aborted) setNotice('Archive preparation canceled.');
      controller.abort();
      finish(controller);
    }
  }

  async function download() {
    if (!preview || !approved || readerId !== session?.user.id) return;
    const controller = begin('save');
    if (!controller) return;
    const stopWatchingBrowser = Platform.OS === 'web' ? watchBrowserFileHandoff(controller) : undefined;
    let retired = false;
    let started = false;
    let handedOff: boolean | undefined;
    const isCurrent = () => {
      if (retired) return false;
      const access = monitor?.getSnapshot();
      retired = !(active.current === controller && !controller.signal.aborted && navigation.isFocused() && isCurrentSession() &&
        currentScope.current.sessionScope === sessionScope && currentScope.current.accessRevision === accessRevision &&
        (!access || (access.status === 'ready' && access.revision === accessRevision)));
      return !retired;
    };
    try {
      if (!isCurrent()) return;
      const contents = JSON.stringify(preview.archive, null, 2);
      const today = toIsoDateInTimeZone(new Date(preview.archive.created_at), preview.access.timezone);
      handedOff = await saveTextFile(safeFileName(`mintea-archive-${today}`, 'json'), contents, 'application/json', isCurrent,
        (signal) => verifyArchiveBeforeSave(client, preview.access, preview.archive.data.account_sharing_history,
          preview.savingsTransfers, preview.openLots, preview.activitySearches, signal, {
            irregularFunding: preview.irregularFunding,
            investmentDisposals: preview.investmentDisposals,
            billPayments: { matches: preview.billPaymentMatches, bills: preview.archive.data.bill_plans,
              transactions: preview.archive.data.transactions },
            subscriptionRates: { rates: preview.subscriptionRates, bills: preview.archive.data.bill_plans,
              transactions: preview.archive.data.transactions },
            ledger: { revisions: preview.ledgerRevisions, transactions: preview.archive.data.transactions,
              attributions: preview.archive.data.family_attributions, catalog: preview.archive.data },
          }), { signal: controller.signal, timeoutMs: 60_000, onHandoff() {
          stopWatchingBrowser?.();
          started = true;
          fileHandoff.current = controller;
          setOperation('handoff');
        } });
      if (handedOff && isCurrent()) setNotice(Platform.OS === 'web' ? 'Archive download started.'
        : 'Share sheet closed. If you saved a copy, look for it at the destination you chose.');
    } catch (caught) {
      if (active.current === controller && !controller.signal.aborted) {
        if (!(caught instanceof FileVerificationTimeout) || !isCurrent()) {
          setPreview(null);
          setApproved(false);
        }
        setError(caught instanceof Error ? caught.message : 'Could not verify access or save the archive. Prepare it again.');
      }
    } finally {
      stopWatchingBrowser?.();
      if (active.current === controller && (controller.signal.aborted || handedOff === false)) {
        const sameScope = isCurrentSession() && currentScope.current.sessionScope === sessionScope &&
          currentScope.current.accessRevision === accessRevision;
        setNotice(sameScope ? 'Archive export canceled. Your preview is still available.' : 'Archive export canceled.');
      }
      if (!started) controller.abort();
      finish(controller);
    }
  }

  function cancel(controller: AbortController, next: 'prepare' | 'save') {
    if (active.current !== controller || fileHandoff.current === controller) return;
    controller.abort();
    finish(controller);
    setNotice(next === 'prepare' ? 'Archive preparation cancelled.' : 'Archive export canceled. Your preview is still available.');
  }
  const controller = active.current;

  return (
    <View className="gap-4">
      <Card className="gap-4 rounded-[22px] p-4 sm:p-5">
        <View className="flex-row items-start gap-3">
          <IconBadge name="archive-outline" size={44} />
          <View className="min-w-0 flex-1 gap-1">
            <Text accessibilityRole="header" aria-level={2} className={heading}>Portable archive</Text>
            <Text className={muted}>Save a free JSON copy of your records in this household.</Text>
          </View>
          <Badge label="JSON" tone="neutral" />
        </View>
        <Text className={muted}>The archive covers all recorded dates and active accounts you can access, including your Private accounts and Family-visible accounts. CSV filters apply only to CSV exports.</Text>
        <Text className={muted}>Includes balance history, transaction details, your synced and shared goals, recorded additions, plans kept on this device, saved reports, bills, budgets, categories, tags, account-specific rules, and manual investments.</Text>
        <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Outside this archive</Text>
          {ARCHIVE_EXCLUSIONS.map((item) => <Text key={item} className={muted}>• {item}</Text>)}
        </View>
        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">Archives support up to {ARCHIVE_LIMIT.toLocaleString()} records. More records require a smaller CSV export.</Text>
        <View className="flex-row flex-wrap items-center gap-2">
          <Button label={preview ? 'Prepare again' : 'Prepare archive'} loading={operation === 'prepare'}
            disabled={operation !== null || !workspace.data || Boolean(workspace.error)} onPress={() => { void prepare(); }} />
          {operation === 'prepare' && controller ? <Button label="Cancel" variant="secondary" onPress={() => cancel(controller, 'prepare')} /> : null}
        </View>
        {operation === 'prepare' ? <Text accessibilityLiveRegion="polite" className={muted}>{progress ? `${progress.toLocaleString()} records loaded` : 'Checking account access…'}</Text> : null}
        {workspace.isPending ? <Text accessibilityLiveRegion="polite" className={muted}>Loading your current workspace…</Text> : null}
        {workspace.error ? <ErrorNotice message="Could not load your workspace." onRetry={() => { void workspace.retry(); }} /> : null}
      </Card>
      {error ? <ErrorNotice message={error} /> : null}
      {preview ? (
        <Card className="gap-4 rounded-[22px] p-4 sm:p-5">
          <PreviewCounts preview={preview} />
          <View className="gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/40">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">This file contains sensitive financial information</Text>
            <Text className={muted}>The JSON file is unencrypted and can include notes, balances, and shared account activity. Store it securely and share it only with people you trust.</Text>
            {preview.archive.data.activity_saved_searches.length ? (
              <Text className={muted}>Your archive includes your saved Activity search names and any text entered in those searches.</Text>
            ) : null}
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: approved, disabled: saving }} aria-checked={approved}
              disabled={saving} onPress={() => setApproved(!approved)}
              className="min-h-11 flex-row items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
              <View aria-hidden className={`h-5 w-5 items-center justify-center rounded border ${approved ? 'border-mint-700 bg-mint-700' : 'border-ink-500 bg-white dark:bg-ink-900'}`}>
                {approved ? <Ionicons name="checkmark" size={14} color="#fff" /> : null}
              </View>
              <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">I understand this file contains sensitive information.</Text>
            </Pressable>
          </View>
          <Button label={Platform.OS === 'web' ? 'Download archive' : 'Save or share archive'} loading={saving} disabled={!approved || operation !== null}
            onPress={() => { void download(); }} className="self-start" />
          {operation === 'save' && controller ? <Button label="Cancel archive export" variant="secondary" onPress={() => cancel(controller, 'save')} /> : null}
        </Card>
      ) : null}
      {notice ? <Text accessibilityLiveRegion="polite" className={muted}>{notice}</Text> : null}
    </View>
  );
}
