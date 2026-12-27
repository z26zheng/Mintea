import { Activity, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Text, View, type GestureResponderEvent } from 'react-native';
import { useFocusEffect, useIsFocused, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountsQuery, categoriesQuery, deleteTransactionRule, fetchTransactionRuleSuggestions, formatMoney,
  merchantsQuery, queryKeys, readTransactionRuleTagSource, setTransactionRuleEnabled, tagsQuery, transactionRulesQuery, type TransactionRuleRow,
} from '@mintea/core';

import { RequireAuth } from '../../components/RequireAuth';
import { LedgerActionDialog } from '../../components/LedgerActionDialog';
import { Button, Card, EmptyState, ErrorNotice, Field, ModalHeader, Screen } from '../../components/ui';
import { RuleListSkeleton, TransactionRuleCard } from '../../components/SmartTransactions';
import { RuleHistoryPanel, RuleSettingsPanel, RuleTagPanel, type RuleTagTarget } from '../../components/RuleReview';
import { useAuth } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { useDismiss } from '../../lib/useDismiss';
import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { focusReturnedControl, routePressOpener } from '../../lib/modalRouteFocus';

type RulePanel = { section: 'conditions' | 'history' | 'delete' | 'tag'; rule: TransactionRuleRow; currency?: string }
  | { section: 'new'; target: Extract<RuleTagTarget, { transactionId: string }> };
type PanelReturnFocus = { opener: unknown; reader: object; deleted?: boolean };
type OpenRulePanel = RulePanel & { id: number; returnFocus: PanelReturnFocus; source?: { transactionId: string; revision: string } };
const panelTitle = { conditions: 'Edit rule settings', history: 'Review past matches', delete: 'Delete this rule?',
  tag: 'Edit tag action', new: 'Set up a rule' };

function conditionLabel(rule: TransactionRuleRow): string {
  const direction = rule.match_direction === 'inflow' ? 'Money in' : rule.match_direction === 'outflow' ? 'Money out' : '';
  const currency = rule.match_currency;
  if (!currency) return direction || 'Any amount';
  const min = rule.match_min_cents === null ? null : formatMoney(rule.match_min_cents, { currency });
  const max = rule.match_max_cents === null ? null : formatMoney(rule.match_max_cents, { currency });
  const bounds = min && max ? min + ' to ' + max : min ? 'At least ' + min : max ? 'Up to ' + max : currency;
  return [direction, bounds].filter(Boolean).join(' · ');
}

function TransactionRules() {
  const { client, session, sessionScope, isCurrentSession } = useAuth();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const router = useRouter();
  const { tagSource, ruleId } = useLocalSearchParams<{ tagSource?: string; ruleId?: string }>();
  const dismiss = useDismiss('/(tabs)/settings');
  const cache = useQueryClient();
  const { isLarge } = useBreakpoint();
  const rules = useQuery(transactionRulesQuery(client));
  const merchants = useQuery(merchantsQuery(client));
  const categories = useQuery(categoriesQuery(client));
  const accounts = useQuery(accountsQuery(client));
  const tags = useQuery(tagsQuery(client));
  const tagSourceQuery = useQuery({
    queryKey: ['transaction-rule-tag-source', session?.user.id, tagSource],
    enabled: Boolean(tagSource),
    queryFn: () => readTransactionRuleTagSource(client, tagSource!),
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const suggestions = useQuery({ queryKey: ['transaction-rule-suggestions'], queryFn: () => fetchTransactionRuleSuggestions(client) });
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<OpenRulePanel | null>(null);
  const panelSequence = useRef(0);
  const currentPanel = useRef<OpenRulePanel | null>(null);
  const heading = useRef<Text>(null);
  const pendingFocus = useRef<PanelReturnFocus | null>(null);
  const busyPanel = useRef<number | null>(null);
  const openedSource = useRef<string | undefined>(undefined);
  const currentSource = useRef(tagSource);
  currentSource.current = tagSource;
  const [message, setMessage] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const checkAccounts = accounts.refetch;
  const checkRules = rules.refetch;
  const checkSuggestions = suggestions.refetch;
  const checkTagSource = tagSourceQuery.refetch;
  useFocusEffect(useCallback(() => {
    let active = true;
    if (tagSource) void checkTagSource({ cancelRefetch: false });
    void checkSuggestions({ cancelRefetch: false });
    void Promise.all([checkAccounts({ cancelRefetch: false }), checkRules({ cancelRefetch: false })])
      .then(() => { if (active) setChecked(true); });
    return () => { active = false; setChecked(false); };
  }, [checkAccounts, checkRules, checkSuggestions, checkTagSource, tagSource]));

  const refresh = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: queryKeys.transactionRules }),
      cache.invalidateQueries({ queryKey: ['transaction-rule-suggestions'] }),
    ]);
  };

  const change = useMutation({
    networkMode: 'always',
    mutationFn: async (input: { rule: TransactionRuleRow; action: 'delete'; panelId: number }
      | { rule: TransactionRuleRow; action: 'toggle'; enabled: boolean }) => {
      if (!isCurrentSession()) throw new Error('Your sign-in changed. Reopen the rule before making changes.');
      if (input.action === 'delete') await deleteTransactionRule(client, input.rule.id, input.rule.updated_at);
      else await setTransactionRuleEnabled(client, input.rule.id, input.enabled, input.rule.updated_at);
    },
    onSuccess: async (_, input) => {
      if (!isCurrentSession()) return;
      if (input.action === 'delete') {
        closePanel(input.panelId, true);
        if (input.rule.id === ruleId) router.setParams({ ruleId: undefined });
      }
      await refresh();
    },
    onSettled: (_, _error, input) => {
      if (input.action === 'delete' && busyPanel.current === input.panelId) busyPanel.current = null;
    },
  });

  const accountById = new Map((accounts.data ?? []).map((account) => [account.id, account]));
  const merchantById = new Map((merchants.data ?? []).map((merchant) => [merchant.id, merchant]));
  const categoryById = new Map((categories.data ?? []).map((category) => [category.id, category]));
  const tagById = new Map((tags.data ?? []).map((tag) => [tag.id, tag]));
  const source = tagSourceQuery.isSuccess && tagSourceQuery.isFetchedAfterMount && !tagSourceQuery.isPaused &&
    !tagSourceQuery.isFetching ? tagSourceQuery.data : null;
  const sourceRule = source?.rule_id ? rules.data?.find(({ id }) => id === source.rule_id) : undefined;
  const needle = search.trim().toLowerCase();
  const activeRules = (rules.data ?? []).filter((rule) => {
    const account = accountById.get(rule.account_id ?? '');
    return account && !account.is_hidden && !account.deleted_at && !account.merged_into_account_id &&
      (!rule.manual_account_only || account.owner_user_id === session?.user.id);
  });
  const filtered = activeRules.filter((rule) => ruleId ? rule.id === ruleId : !needle ||
    [rule.match_description, rule.name, rule.tag_id ? tagById.get(rule.tag_id)?.name : undefined, accountById.get(rule.account_id ?? '')?.name]
      .some((value) => value?.toLowerCase().includes(needle)));
  const queryError = rules.error ?? merchants.error ?? categories.error ?? accounts.error ?? tags.error;
  const isPending = rules.isPending || merchants.isPending || categories.isPending || accounts.isPending || tags.isPending;
  const unavailable = accounts.isError || rules.isError || accounts.isPaused || rules.isPaused;
  const manualRuleReady = focused && checked && !unavailable && rules.isSuccess && !rules.isFetching && !rules.isPlaceholderData &&
    accounts.isSuccess && !accounts.isFetching && !accounts.isPlaceholderData && isCurrentSession();
  const sourceReady = !tagSource || Boolean(source && (!source.rule_id || sourceRule));

  function showPanel(panel: RulePanel, source?: OpenRulePanel['source'], event?: GestureResponderEvent) {
    if (event && (!navigation.isFocused() || !isCurrentSession())) return;
    const opener = Platform.OS === 'web' && event ? routePressOpener(event.currentTarget) : null;
    const next = { ...panel, source, id: panelSequence.current++, returnFocus: { opener, reader: sessionScope } };
    pendingFocus.current = null;
    currentPanel.current = next;
    setOpen(next);
    change.reset();
    setMessage(null);
  }

  function closePanel(panelId: number, completed = false) {
    const panel = currentPanel.current;
    if (!panel || panel.id !== panelId || (!completed && busyPanel.current === panelId)) return false;
    if (panel.source && panel.source.transactionId !== currentSource.current) return false;
    if (Platform.OS === 'web' && panel.returnFocus.reader === sessionScope && navigation.isFocused() && isCurrentSession()) {
      // A deleted rule can still be visible in the cache until the list refreshes.
      pendingFocus.current = completed && panel.section === 'delete'
        ? { ...panel.returnFocus, deleted: true } : panel.returnFocus;
    }
    currentPanel.current = null;
    setOpen(null);
    if (panel.source) router.setParams({ tagSource: undefined });
    return true;
  }

  function panelSaved(panelId: number, text: string, invalidateTransactions = false) {
    if (closePanel(panelId, true)) setMessage(text);
    if (invalidateTransactions) void cache.invalidateQueries();
    else void refresh();
  }

  useEffect(() => {
    if (!tagSource) { openedSource.current = undefined; return; }
    if (!checked || unavailable || !source || !sourceReady || openedSource.current === tagSource) return;
    openedSource.current = tagSource;
    const sourceRevision = { transactionId: tagSource, revision: source.source_revision };
    if (sourceRule) showPanel({ section: 'tag', rule: sourceRule }, sourceRevision);
    else showPanel({ section: 'new', target: { transactionId: tagSource, source } }, sourceRevision);
  }, [checked, source, sourceReady, sourceRule, tagSource, unavailable]);

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (Platform.OS !== 'web' || open || !target) return;
    if (!focused || !isCurrentSession() || target.reader !== sessionScope) {
      pendingFocus.current = null;
      return;
    }
    const start = performance.now();
    const interruptions = ['keydown', 'pointerdown', 'visibilitychange'] as const;
    let frame = 0;
    function cancel() {
      if (pendingFocus.current === target) pendingFocus.current = null;
      cancelAnimationFrame(frame);
      stop();
      for (const type of interruptions) document.removeEventListener(type, cancel, true);
    }
    function restore() {
      if (!target || pendingFocus.current !== target || currentPanel.current || !navigation.isFocused() || !isCurrentSession()) {
        cancel();
        return;
      }
      const elapsed = performance.now() - start;
      const title = heading.current as unknown as HTMLElement | null;
      // The modal may already have returned focus to a button about to disappear.
      // Leave a new selection alone. Only the scene or that exact button can yield focus.
      const active = document.activeElement as HTMLElement | null;
      const replaceFocus = target.deleted && active === target.opener
        ? active : title?.closest<HTMLElement>('main.mintea-detail-scene') ?? null;
      const result = focusReturnedControl({ opener: target.deleted ? null : target.opener, fallback: () => title,
        replaceFocus, waitIfDisabled: elapsed < 250 });
      if (result === 'wait' && elapsed < 500) frame = requestAnimationFrame(restore);
      else cancel();
    }
    const stop = navigation.addListener('blur', cancel);
    for (const type of interruptions) document.addEventListener(type, cancel, true);
    frame = requestAnimationFrame(restore);
    return cancel;
  }, [focused, isCurrentSession, navigation, open, sessionScope]);

  const currentRule = open && 'rule' in open ? activeRules.find((rule) => rule.id === open.rule.id) : undefined;
  const panelMatchesRoute = Boolean(open && (!open.source || tagSource === open.source.transactionId));
  const panelVerified = checked && !unavailable && !isPending && (!open?.source || sourceReady)
    && (open?.section === 'new' || Boolean(currentRule && (!currentRule.manual_account_only || manualRuleReady)));
  const stale = Boolean(open && (open.source && source?.source_revision !== open.source.revision
    || 'rule' in open && currentRule?.updated_at !== open.rule.updated_at
    || open.section === 'conditions' && open.currency !== accountById.get(open.rule.account_id ?? '')?.currency));

  return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Transaction rules" titleRef={heading} onClose={dismiss} />
      {queryError ? <ErrorNotice message={queryError.message} onRetry={() => {
        void Promise.all([rules.refetch(), merchants.refetch(), categories.refetch(), accounts.refetch(), tags.refetch()]);
      }} /> : null}
      {!queryError && unavailable ? <ErrorNotice message="Reconnect to verify your accounts and rules." onRetry={() => {
        void Promise.all([checkAccounts(), checkRules(), checkSuggestions()]);
      }} /> : null}
      {unavailable ? null : isPending || !checked ? <RuleListSkeleton /> : (
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'} contentContainerClassName="gap-4 p-4 pb-16">
          {message ? <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-200">{message}</Text> : null}
          {change.error ? <ErrorNotice message={change.error.message} onRetry={() => { change.reset(); void refresh(); }} /> : null}
          {tagSource && !panelMatchesRoute ? (
            tagSourceQuery.isError || tagSourceQuery.isPaused ? (
              <ErrorNotice message={tagSourceQuery.error?.message ?? 'Could not verify this transaction.'}
                onRetry={() => { void tagSourceQuery.refetch(); }} />
            )
              : source?.rule_id && !sourceRule && !rules.isFetching ? (
                <ErrorNotice message="This rule changed. Reload it before adding a tag." onRetry={() => {
                  void Promise.all([rules.refetch(), tagSourceQuery.refetch()]);
                }} />
              ) : <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Checking this transaction…</Text>
          ) : null}
          <View className={isLarge && !ruleId && suggestions.data?.length ? 'flex-row items-start gap-4' : 'gap-4'}>
            <View className="min-w-0 flex-1 gap-3">
              {ruleId ? <Button label="Show all rules" variant="secondary" className="self-start"
                onPress={() => { setSearch(''); router.setParams({ ruleId: undefined }); }} />
                : activeRules.length ? <Field label="Find a rule" value={search} onChangeText={setSearch}
                  placeholder="Account, description, or rule name" autoCorrect={false} /> : null}
              {filtered.length ? filtered.map((rule) => {
                const merchant = rule.merchant_id ? merchantById.get(rule.merchant_id) : undefined;
                const category = rule.category_id ? categoryById.get(rule.category_id) : undefined;
                const account = accountById.get(rule.account_id ?? '');
                return (
                  <TransactionRuleCard
                    key={rule.id}
                    rule={rule}
                    merchantName={merchant?.name}
                    categoryLabel={category?.name}
                    tagLabel={rule.tag_id ? tagById.get(rule.tag_id)?.name : undefined}
                    accountName={account?.name ?? 'Account'}
                    conditionLabel={conditionLabel(rule)}
                    unavailableManualScope={Boolean(rule.manual_account_only &&
                      (account?.visibility !== 'private' || !account.is_manual || account.plaid_item_id || account.plaid_account_id))}
                    busy={change.isPending || panelMatchesRoute || (rule.manual_account_only && !manualRuleReady)}
                    onToggle={(enabled) => {
                      if ((!rule.manual_account_only || manualRuleReady) && isCurrentSession()) change.mutate({ rule, enabled, action: 'toggle' });
                    }}
                    onRequestDelete={(event) => showPanel({ section: 'delete', rule }, undefined, event)}
                    onEditConditions={(event) => showPanel({ section: 'conditions', rule, currency: account?.currency }, undefined, event)}
                    onEditTag={(event) => showPanel({ section: 'tag', rule }, undefined, event)}
                    onPreviewHistory={(event) => { if (!rule.manual_account_only) showPanel({ section: 'history', rule }, undefined, event); }}
                  />
                );
              }) : <Card>
                <EmptyState icon="flash-outline" title={ruleId ? 'Saved rule unavailable' : needle ? 'No matching rules' : 'No saved rules'}
                  message={ruleId ? 'Open all rules to see the ones you can manage.' : needle ? 'Try a different account or description.' :
                    'Open a saved purchase or deposit in a private manual cash, bank or credit card account and choose Set up a rule under Organize. For a linked account, open a posted bank transaction.'}
                  action={ruleId || needle ? undefined : <Button label="Open Activity" variant="secondary"
                    onPress={() => router.navigate('/(tabs)/transactions')} />} />
              </Card>}
            </View>
            {!ruleId && suggestions.isSuccess && !suggestions.isPaused && !suggestions.isFetching && suggestions.data.length ? (
              <View className={isLarge ? 'w-[320px] shrink-0 gap-3' : 'gap-3'}>
                <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-100">Repeated cleanups</Text>
                {suggestions.data.map((suggestion) => (
                  <Card key={suggestion.transaction_id} className="gap-2 p-4">
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-100">{suggestion.merchant_name}</Text>
                    <Text className="text-sm text-ink-600 dark:text-ink-400">{suggestion.bank_description}</Text>
                    <Text className="text-xs text-ink-600 dark:text-ink-400">
                      {suggestion.account_name} · {suggestion.observed_count} reviewed transactions
                    </Text>
                    <Button label="Review latest transaction" variant="secondary" onPress={() => router.push({
                      pathname: '/transaction/[id]', params: { id: suggestion.transaction_id },
                    })} />
                  </Card>
                ))}
              </View>
            ) : null}
          </View>
        </ScrollView>
      )}
      {open && panelMatchesRoute ? (
        <RulePanelDialog key={open.id} open={open} visible={focused} verified={panelVerified} stale={stale}
          tags={tags.data ?? []} checking={!checked || (Boolean(open.source) && tagSourceQuery.isFetching)}
          deleting={change.isPending} deleteError={change.error?.message}
          onChangeBusy={(busy) => {
            if (busy && currentPanel.current?.id === open.id) busyPanel.current = open.id;
            else if (!busy && busyPanel.current === open.id) busyPanel.current = null;
          }}
          onClose={() => closePanel(open.id)}
          onSaved={(text, invalidateTransactions) => panelSaved(open.id, text, invalidateTransactions)}
          onRefreshRule={() => { void refresh(); }}
          onSettings={open.section === 'tag' && open.source ? () => {
            if (stale || !panelVerified || !closePanel(open.id)) return;
            showPanel({ section: 'conditions', rule: open.rule, currency: accountById.get(open.rule.account_id ?? '')?.currency });
          } : undefined}
          onDelete={() => {
            if (open.section !== 'delete' || stale || !panelVerified || currentPanel.current?.id !== open.id ||
                busyPanel.current !== null || !isCurrentSession()) return;
            busyPanel.current = open.id;
            change.mutate({ rule: open.rule, panelId: open.id, action: 'delete' });
          }} />
      ) : null}
    </Screen>
  );
}

function RulePanelDialog({ open, visible, verified, stale, checking, tags, deleting, deleteError,
  onChangeBusy, onClose, onSaved, onRefreshRule, onSettings, onDelete,
}: {
  open: OpenRulePanel; visible: boolean; verified: boolean; stale: boolean; checking: boolean;
  tags: Parameters<typeof RuleTagPanel>[0]['tags']; deleting: boolean; deleteError?: string;
  onChangeBusy: (busy: boolean) => void; onClose: () => void;
  onSaved: (message: string, invalidateTransactions?: boolean) => void; onRefreshRule: () => void;
  onSettings?: () => void; onDelete: () => void;
}) {
  const locked = !verified || stale;
  const rule = 'rule' in open ? open.rule : null;
  const tagTarget = rule ? { rule } : open.section === 'new' ? open.target : null;
  const householdId = rule?.household_id ?? (open.section === 'new' ? open.target.source.household_id : undefined);

  return (
    <LedgerActionDialog title={panelTitle[open.section]} visible={visible} onClose={onClose}>
      {!verified ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
        {checking ? 'Checking your access and the current rule…' : 'This rule or transaction is no longer available to review.'}
      </Text> : stale ? <ErrorNotice message="The rule or its source changed. Close and reopen it to review the latest details." /> : null}
      <Activity mode={verified ? 'visible' : 'hidden'}>
        {rule ? <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{rule.match_description}</Text> : null}
        {open.section === 'conditions' ? (
          <RuleSettingsPanel rule={open.rule} currency={open.currency} disabled={locked} onBusyChange={onChangeBusy}
            onClose={onClose} onSaved={() => onSaved('Rule settings saved.')} />
        ) : open.section === 'history' ? (
          <RuleHistoryPanel rule={open.rule} disabled={locked} onBusyChange={onChangeBusy}
            onClose={onClose} onRefreshRule={onRefreshRule}
            onApplied={(count) => onSaved(`Updated ${count} past ${count === 1 ? 'transaction' : 'transactions'}.`, true)} />
        ) : open.section === 'delete' ? (
          <>
            <Text className="text-sm text-ink-600 dark:text-ink-300">Existing transactions keep their cleanup.</Text>
            {deleteError ? <ErrorNotice message={deleteError} onRetry={onRefreshRule} /> : null}
            <View className="flex-row flex-wrap gap-2">
              <Button label="Cancel" variant="secondary" disabled={deleting} onPress={onClose} />
              <Button label="Delete rule" variant="danger" disabled={locked} loading={deleting} onPress={onDelete} />
            </View>
          </>
        ) : tagTarget ? (
          <RuleTagPanel target={tagTarget} tags={tags.filter((tag) => tag.household_id === householdId)} disabled={locked}
            onBusyChange={onChangeBusy} onClose={onClose} onOpenSettings={onSettings}
            onSaved={() => onSaved('Rule saved.', true)} />
        ) : null}
      </Activity>
    </LedgerActionDialog>
  );
}

export default function TransactionRulesRoute() {
  return <RequireAuth><TransactionRules /></RequireAuth>;
}
