import { Fragment, useId, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useIsFocused, useNavigation, type Href } from 'expo-router';
import { DisconnectBank } from './DisconnectBank';
import { ConnectBankBalance } from './ConnectBankBalance';
import { PlaidActivityReviews } from './PlaidActivityReviews';
import { bankConnectionSnapshot, SavedBankAuthorization, type CheckedSavedAuthorization } from './SavedBankAuthorization';
import { onlineManager, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  assessConnection, formatFullDate, formatPlaidPhoneNumber, normalizePlaidPhoneNumber,
  profileQuery, queryKeys, disconnectPlaidItem, fetchAccounts, fetchPlaidDisconnectProgress, fetchPlaidItems, type PlaidDisconnectMode,
  tryToIsoDateInTimeZone, updatePlaidItemPhone, type BankConnection, type PlaidExchangeStatus, type PlaidLinkAvailability,
} from '@mintea/core';

import { accountTypeLabels } from '../../lib/accountDisambiguation';
import { useAuth } from '../../lib/auth';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { bankConnectionLabels } from '../../lib/bankConnectionLabels';
import { bankConnectionIntent, simplefinImportHref } from '../../lib/bankConnectionNavigation';
import { useDeviceLock } from '../../lib/deviceLock';
import { deviceLockCoversSession } from '../../lib/deviceLockState';
import { useRouteModal } from '../../lib/routeModal';
import { withQueryDeadline, withRequestDeadline } from '../../lib/requestDeadline';
import { plaidExchangeReviewBusy, usePlaidConnect, usePlaidExchangeReview, type PlaidExchangeReview } from '../../lib/usePlaidConnect';
import { Button, Card, Divider, ErrorNotice, Field, Skeleton } from '../ui';
import { BankAvailability } from '../BankAvailability';
import { PlaidConnectOptions, PlaidConnectionFeedback } from '../PlaidConnectOptions';
import { LinkAccountButton } from '../PlaidLink';
import { BankCoverageRequest, SimplefinBankOption, statementAccountGuidance } from '../PlaidLinkFailure';
import { SimplefinConnection } from '../SimplefinConnection';
import { ConnectionDetail } from '../ConnectionHealth';
import { RefreshFeedback, useAccountRefresh } from '../AccountRefresh';
import { SettingsDisclosure, SettingsHeading, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';
import { sameSettingsConnection, type BankPhoneDraft, type SettingsDrafts } from './settingsDrafts';
import { settingsBankDisconnectKey } from './settingsMutations';

const offlineDisconnect = new Error('Connect to the internet before disconnecting your bank.');
const unconfirmedDisconnect = 'Could not confirm this disconnection. Check its current status before trying again.';
const refreshBalanceNote = 'Syncs transactions and checks the latest balances available from Plaid. Check your bank for current amounts.';

function LinkedBankAccounts({ item, fallback }: { item: BankConnection; fallback?: () => Text | null }) {
  const { client, sessionScope, isCurrentSession } = useAuth();
  const cache = useQueryClient();
  const navigation = useNavigation();
  const openModal = useRouteModal();
  const heading = useRef<Text>(null);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const key = [...queryKeys.accounts, 'bank-identification', item.household_id, item.owner_user_id, item.id] as const;
  const accounts = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const rows = await withQueryDeadline(signal, (current) => fetchAccounts(client, current), 'Could not check the linked accounts.');
      if (!isCurrentSession()) throw new Error('Your sign-in changed.');
      return {
        sessionScope,
        rows: rows.filter((account) => account.plaid_item_id === item.id && account.owner_user_id === item.owner_user_id &&
          account.household_id === item.household_id && !account.deleted_at && !account.merged_into_account_id && !account.is_manual)
          .map(({ id, name, type, mask }) => ({ id, name, type, lastFour: mask?.match(/[0-9]{4}$/)?.[0] })),
      };
    },
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    retry: false,
    // The result belongs to the exact sign-in that read it.
    structuralSharing: false,
  });
  const current = accounts.isSuccess && accounts.isFetchedAfterMount && !accounts.isFetching && !accounts.isPaused &&
    !accounts.isPlaceholderData && isCurrentSession() && accounts.data.sessionScope === sessionScope ? accounts.data : undefined;

  return (
    <View className="gap-1">
      <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={4}
        className="text-sm font-medium text-ink-700 dark:text-ink-200">Linked accounts</Text>
      {current?.rows.length ? current.rows.map((account) => {
        const type = accountTypeLabels[account.type];
        const detail = account.lastFour ? `${type} ending in ${account.lastFour}` : type;
        return (
          <Pressable key={account.id} accessibilityRole="button" accessibilityLabel={`Open ${account.name}, ${detail}`}
            className="min-h-11 max-w-full self-start justify-center rounded-md px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600"
            onPress={(event) => {
              const latest = cache.getQueryState(key);
              if (!live.current || !navigation.isFocused() || !isCurrentSession() || latest?.data !== current ||
                  latest.fetchStatus !== 'idle' || latest.isInvalidated || latest.status !== 'success') return;
              openModal({ pathname: '/account/[id]', params: { id: account.id } }, event.currentTarget, () => heading.current ?? fallback?.());
            }}>
            <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">{account.name}</Text>
            <Text className="text-sm text-ink-600 dark:text-ink-400">{detail}</Text>
          </Pressable>
        );
      }) : (
        <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-600 dark:text-ink-400">
          {current ? 'No linked accounts to show.' : accounts.isPaused ? 'Reconnect to check the linked accounts.'
            : accounts.isError ? 'Could not check the linked accounts.' : 'Checking linked accounts…'}
        </Text>
      )}
      {accounts.isError && !accounts.isFetching ? (
        <Button label="Check linked accounts again" variant="ghost" onPress={() => void accounts.refetch()} />
      ) : null}
    </View>
  );
}

function Bank({ item, label, timeZone, onDisconnected, expanded, onToggle, busy, pendingMode, phoneDraft, onPhoneDraft, targetRef,
  refreshing, verifiedStatus, refreshStatus, onImport, showOwnerDetails, linkedAccountsFallback, canCheckCurrentBalance }: {
  expanded: boolean;
  onToggle: () => void;
  busy: boolean;
  pendingMode?: PlaidDisconnectMode;
  item: BankConnection;
  label: string;
  timeZone?: string;
  onDisconnected: (message: string) => void;
  phoneDraft?: BankPhoneDraft;
  onPhoneDraft: (draft?: BankPhoneDraft, expected?: BankPhoneDraft) => void;
  targetRef?: Ref<View>;
  refreshing: boolean;
  verifiedStatus: boolean;
  refreshStatus: () => Promise<void>;
  onImport?: (opener: unknown) => void;
  showOwnerDetails?: boolean;
  linkedAccountsFallback?: () => Text | null;
  canCheckCurrentBalance?: () => boolean;
}) {
  const { client, session, sessionScope } = useAuth();
  const queries = useQueryClient();
  const [action, setAction] = useState<'phone' | 'disconnect' | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const checkInFlight = useRef(false);
  const reviewedScope = useRef<{ session: object; itemId: string } | null>(null);
  const running = useRef<object | null>(null);
  useLayoutEffect(() => {
    reviewedScope.current = { session: sessionScope, itemId: item.id };
    return () => { reviewedScope.current = null; };
  }, [sessionScope, item.id, item.household_id, item.owner_user_id]);
  const uncertaintyKey = ['unconfirmed-bank-disconnect', item.owner_user_id, item.household_id, item.id] as const;
  const { data: needsCheck } = useQuery({ queryKey: uncertaintyKey, queryFn: () => false, enabled: false, gcTime: Infinity });
  const owner = session?.user.id === item.owner_user_id;
  const assessedHealth = assessConnection(item, new Date(), owner);
  const liveBank = item.plaid_environment !== 'sandbox';
  const repairPaused = owner && liveBank && assessedHealth.action === 'reconnect';
  const setupPaused = owner && liveBank && item.error_code === 'INITIAL_SETUP_PENDING';
  const health = repairPaused || setupPaused ? {
    ...assessedHealth,
    detail: repairPaused ? 'Reconnecting live banks is paused. Your saved history is still here.'
      : 'Finishing live bank setup is paused. You can review or disconnect this connection.',
    action: 'import-statement' as const,
  } : assessedHealth;
  const environment = owner && showOwnerDetails ? item.plaid_environment : null;
  const source = environment === 'sandbox' ? 'Plaid Sandbox' : environment === 'production' ? 'Real bank via Plaid' : null;
  const snapshot = {
    id: item.id, household_id: item.household_id, owner_user_id: item.owner_user_id, plaid_phone_number: item.plaid_phone_number,
  };
  const savedPhone = item.plaid_phone_number ?? '';
  const draft = owner && phoneDraft && sameSettingsConnection(phoneDraft.item, item) ? phoneDraft : undefined;
  const number = draft?.value ?? savedPhone;
  const stale = !!draft && draft.item.plaid_phone_number !== item.plaid_phone_number;
  const phone = normalizePlaidPhoneNumber(number);
  const invalid = !!number.trim() && !phone;
  const refreshSavedPhone = () => queries.invalidateQueries({ queryKey: queryKeys.plaidItems });
  const phoneEdit = useMutation({
    mutationKey: ['settings'],
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    mutationFn: async ({ reviewed, value }: { reviewed: BankPhoneDraft; value: string | null }) => {
      if (!onlineManager.isOnline()) throw new Error('Connect to save this phone label.');
      return updatePlaidItemPhone(client, reviewed.item, value);
    },
    onSuccess: async (saved, { reviewed }) => {
      if (!saved) {
        void refreshSavedPhone();
        return;
      }
      setAction(null);
      onPhoneDraft(undefined, reviewed);
      await refreshSavedPhone();
    },
    onError: () => { void refreshSavedPhone(); },
  });
  const mutation = useMutation({
    mutationKey: settingsBankDisconnectKey,
    networkMode: 'always',
    retry: false,
    mutationFn: async ({ mode, scope }: { mode: PlaidDisconnectMode; scope: object; draft?: BankPhoneDraft }) => {
      if (!owner) throw new Error('Only the connection owner can make this change.');
      if (!onlineManager.isOnline()) throw offlineDisconnect;
      if (reviewedScope.current !== scope) throw new Error('The reviewed bank connection changed.');
      // Allow the provider's 25-second operation to settle while keeping local exit bounded.
      const result = await withRequestDeadline((signal) => disconnectPlaidItem(client, item.id, mode, {}, signal), unconfirmedDisconnect, 35_000);
      if (result?.removed !== true || result.mode !== mode) throw new Error(unconfirmedDisconnect);
      return result;
    },
    onSuccess: (result, { scope, draft: submittedDraft }) => {
      if (reviewedScope.current === scope) {
        const bank = item.institution_name || 'Bank';
        const count = result.accountsKept + result.accountsRemoved;
        onDisconnected(`${bank} disconnected. ${count} ${count === 1 ? 'account' : 'accounts'} ${result.mode === 'keep' ? 'kept' : 'archived'}.`);
        setAction(null);
        if (submittedDraft) onPhoneDraft(undefined, submittedDraft);
      }
      // The disconnect is complete. Refresh the workspace without holding the session open.
      void queries.invalidateQueries();
    },
    onError: (error) => {
      if (error === offlineDisconnect) return;
      queries.setQueryData(uncertaintyKey, true);
      void queries.invalidateQueries({ queryKey: ['plaid-disconnect-progress'] });
    },
    onSettled: (_, _error, { scope }) => { if (running.current === scope) running.current = null; },
  });
  const close = () => { mutation.reset(); phoneEdit.reset(); setAction(null); };
  const disconnectBusy = mutation.isPending || refreshing || !verifiedStatus || checking || needsCheck === true;
  function disconnect(mode: PlaidDisconnectMode) {
    const scope = reviewedScope.current;
    if (!scope || scope.session !== sessionScope || scope.itemId !== item.id || !owner || busy || running.current || disconnectBusy ||
        queries.getQueryData(uncertaintyKey) || (pendingMode && pendingMode !== mode)) return;
    running.current = scope;
    mutation.mutate({ mode, scope, ...(draft ? { draft } : {}) });
  }
  async function checkDisconnection() {
    const scope = reviewedScope.current;
    if (!scope || !owner || running.current || checkInFlight.current) return;
    if (!onlineManager.isOnline()) {
      setCheckError('Reconnect to check the disconnection.');
      return;
    }
    checkInFlight.current = true;
    setChecking(true);
    setCheckError(null);
    try {
      await refreshStatus();
      if (reviewedScope.current !== scope) return;
      queries.setQueryData(uncertaintyKey, false);
      mutation.reset();
      setAction(null);
    } catch {
      if (reviewedScope.current === scope) setCheckError('Could not check this disconnection. Try again.');
    } finally {
      checkInFlight.current = false;
      if (reviewedScope.current === scope) setChecking(false);
    }
  }
  const date = item.last_balance_refreshed_at && new Date(item.last_balance_refreshed_at);
  const refreshedOn = date && timeZone ? tryToIsoDateInTimeZone(date, timeZone) : null;
  const balanceSource = environment === 'production'
    ? 'Balances come from Plaid’s last available data. Check your bank for current amounts.'
    : environment === 'sandbox'
      ? 'Sandbox uses test transactions and balances.'
      : 'Balances may lag behind your bank. Check your bank for current amounts.';

  const detail = pendingMode ? 'Disconnect pending' : draft ? `${health.label} · Unsaved phone draft` : health.label;
  return (
    <SettingsDisclosure targetRef={targetRef} label={label} icon="business-outline"
      detail={source ? `${source} · ${detail}` : detail}
      expanded={expanded} disabled={busy} onToggle={() => { close(); onToggle(); }}>
      <View className="gap-1">
        {pendingMode ? (
          <Text className="text-sm text-ink-600 dark:text-ink-400">
            Bank updates are paused until the disconnection finishes.
          </Text>
        ) : <ConnectionDetail health={health} />}
        <Text className="text-sm text-ink-600 dark:text-ink-400">{balanceSource}</Text>
        {refreshedOn ? <Text className="text-sm text-ink-600 dark:text-ink-400">
          {`Last recorded real-time update for at least one balance: ${formatFullDate(refreshedOn)}.`}
        </Text> : null}
      </View>
      {expanded && owner && showOwnerDetails ? <LinkedBankAccounts item={item} fallback={linkedAccountsFallback} /> : null}
      {expanded && owner && !action && !pendingMode && !needsCheck && canCheckCurrentBalance?.() ? (
        <ConnectBankBalance target={{ itemId: item.id, ownerId: item.owner_user_id, householdId: item.household_id }} label={label} sessionScope={sessionScope}
          mayAct={() => reviewedScope.current?.session === sessionScope && reviewedScope.current.itemId === item.id &&
            !queries.getQueryData(uncertaintyKey) && canCheckCurrentBalance()} />
      ) : null}
      {!owner ? <Text className="text-sm text-ink-500 dark:text-ink-400">Managed by the family member who connected this bank.</Text>
        : needsCheck ? <View className="gap-2">
          <ErrorNotice message={checkError ?? unconfirmedDisconnect} />
          <Button label="Check disconnection" variant="secondary" loading={checking} onPress={() => void checkDisconnection()} />
        </View>
        : pendingMode ? (
          <View className="gap-2">
            <Text className="text-sm text-ink-600 dark:text-ink-400">
              {pendingMode === 'keep'
                ? 'Your accounts and saved balances will be kept. Manual balance edits require a supported currency.'
                : 'Your accounts will be archived.'}
            </Text>
            {draft ? (
              <Button label="Discard phone draft" variant="ghost" disabled={busy}
                onPress={() => { onPhoneDraft(); close(); }} />
            ) : null}
            <Button label="Finish disconnection" loading={mutation.isPending} disabled={disconnectBusy} onPress={() => disconnect(pendingMode)} />
          </View>
        ) : action === 'phone' ? (
          <View className="gap-3">
            <Field label="Plaid phone number" value={number}
              onChangeText={(value) => {
                const reviewed = draft?.item ?? snapshot;
                onPhoneDraft(value === (reviewed.plaid_phone_number ?? '') && !stale ? undefined : { value, item: reviewed });
              }}
              autoFocus={Platform.OS === 'web'} autoComplete="tel" keyboardType="phone-pad" placeholder="(415) 555-0010" editable={!phoneEdit.isPending}
              error={invalid ? 'Include the country code for numbers outside the US or Canada.' : undefined} />
            <Text className="text-sm leading-5 text-ink-500 dark:text-ink-400">
              This labels the connection in Mintea. Clear the field to remove the label. Your phone number at the bank stays the same.
            </Text>
            {stale ? <>
              <ErrorNotice message={savedPhone ? `The saved phone now ends in ${savedPhone.slice(-4)}.` : 'The saved phone was removed.'} />
              <Button label="Keep my draft" variant="secondary" disabled={phoneEdit.isPending} onPress={() => {
                phoneEdit.reset();
                onPhoneDraft(!invalid && phone === item.plaid_phone_number ? undefined : { value: number, item: snapshot });
              }} />
            </> : phoneEdit.isSuccess && !phoneEdit.data
              ? <ErrorNotice message="The saved connection changed. Refresh it to review your draft." onRetry={refreshSavedPhone} />
              : phoneEdit.isError ? <ErrorNotice message={phoneEdit.error.message} /> : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              <Button label={draft ? 'Discard draft' : 'Cancel'} variant="ghost" disabled={phoneEdit.isPending}
                onPress={() => { onPhoneDraft(); close(); }} />
              <Button label={number.trim() ? 'Save phone' : 'Remove phone'} loading={phoneEdit.isPending}
                disabled={invalid || stale || (phone || null) === (item.plaid_phone_number || null)}
                onPress={() => phoneEdit.mutate({ reviewed: draft ?? { item: snapshot, value: number }, value: phone || null })} />
            </View>
          </View>
        ) : action === 'disconnect' ? (
          <DisconnectBank connectionLabel={source ? `${label} (${source})` : label}
            headingLevel={4} busy={disconnectBusy} submitting={mutation.isPending} onCancel={close}
            onConfirm={disconnect} />
        ) : (
          <View className="gap-2">
            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1 gap-1">
                <Text className="text-sm font-medium text-ink-700 dark:text-ink-200">Plaid phone number</Text>
                <Text className="text-sm text-ink-500 dark:text-ink-400">
                  {item.plaid_phone_number ? formatPlaidPhoneNumber(item.plaid_phone_number) : 'None saved'}
                </Text>
              </View>
              <Button label={draft ? 'Resume phone draft' : 'Edit phone'} variant="ghost" onPress={() => setAction('phone')} />
            </View>
            {health.action === 'reconnect' ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                Reconnect keeps the same bank connection.
              </Text>
            ) : health.action === 'import-statement' ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                Choose the matching existing account and review the transactions before importing.
              </Text>
            ) : null}
            <View className="flex-row flex-wrap items-center justify-end gap-2">
              {health.action === 'reconnect' ? (
                <LinkAccountButton label="Reconnect" itemId={item.id} onLinked={() => queries.invalidateQueries()}
                  onImportStatement={owner && !busy && !refreshing && verifiedStatus && onImport ? (opener) => {
                    if (reviewedScope.current?.session === sessionScope && reviewedScope.current.itemId === item.id) onImport(opener);
                  } : undefined} />
              ) : null}
              {health.action === 'import-statement' ? (
                <Button label="Import statements" variant="secondary" disabled={busy || refreshing || !verifiedStatus || !onImport}
                  onPress={(event) => { if (!busy && !refreshing && verifiedStatus) onImport?.(event.currentTarget); }} />
              ) : null}
              <Button label="Disconnect" variant="secondary" disabled={disconnectBusy} onPress={() => setAction('disconnect')} />
            </View>
          </View>
        )}
      {mutation.isError && !needsCheck ? <ErrorNotice message={mutation.error.message} /> : null}
    </SettingsDisclosure>
  );
}

export function BankSettings({ topic, onTopic, targetRef, phoneDrafts, onPhoneDraft }: SettingsPanelProps & {
  phoneDrafts: SettingsDrafts['bankPhones'];
  onPhoneDraft: (id: string, draft?: BankPhoneDraft, expected?: BankPhoneDraft) => void;
}) {
  const { client, session, isCurrentSession } = useAuth();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const queries = useQueryClient();
  const { review: exchangeReview, enrollmentPaused, unavailableReview, store: exchange, checkStatus: checkExchangeStatus, checkAvailability } = usePlaidExchangeReview();
  const access = useAccountAccess();
  const device = useDeviceLock();
  const { retryConfirmation } = usePlaidConnect(access);
  const confirmationView = useRef<object | null>(null);
  const [checkedExchange, setCheckedExchange] = useState<{
    store: typeof exchange; review: PlaidExchangeReview | null; status: PlaidExchangeStatus;
    availability?: PlaidLinkAvailability['availability']; saved: CheckedSavedAuthorization | null;
  } | null>(null);
  const [exchangeCheckError, setExchangeCheckError] = useState<{ store: typeof exchange; message: string } | null>(null);
  const checked = checkedExchange?.store === exchange ? checkedExchange : null;
  const [checkingExchange, setCheckingExchange] = useState<typeof exchange>(undefined);
  const checkingExchangeRef = useRef<typeof exchange>(undefined);
  const checkGeneration = useRef(0);
  const connectionsHeading = useRef<Text>(null);
  const refreshBalanceNoteId = useId();
  const importButton = useRef<View>(null);
  const simplefinButton = useRef<View>(null);
  const openModal = useRouteModal();
  const itemsKey = [...queryKeys.plaidItems, 'settings', session?.user.id] as const;
  const disconnectProgressKey = ['plaid-disconnect-progress', session?.user.id] as const;
  const items = useQuery({
    refetchOnMount: 'always',
    // Keep the owner-only projection separate from the basic connection list.
    queryKey: itemsKey,
    queryFn: ({ signal }) => withQueryDeadline(signal, (current) =>
      fetchPlaidItems(client, current, { includeEnvironment: true }), 'Could not load bank connections.'),
    networkMode: 'always', retry: false, gcTime: 0,
  });
  const { refetch: refetchItems } = items;
  const progress = useQuery({
    queryKey: disconnectProgressKey,
    queryFn: ({ signal }) => withQueryDeadline(signal, (current) => fetchPlaidDisconnectProgress(client, current), 'Could not check bank disconnections.'),
    enabled: Boolean(session),
    refetchOnMount: 'always',
    networkMode: 'always', retry: false,
  });
  async function refreshStatus() {
    const [latestItems, latestProgress] = await Promise.all([items.refetch(), progress.refetch()]);
    if (!latestItems.isSuccess || !latestProgress.isSuccess || latestItems.isPaused || latestProgress.isPaused) {
      throw new Error('Could not check bank disconnections.');
    }
  }
  const verifiedStatus = progress.isSuccess && progress.isFetchedAfterMount && !progress.isPaused && !progress.isPlaceholderData;
  const pendingModes = new Map((verifiedStatus ? progress.data : undefined)?.map(({ item_id, mode }) => [item_id, mode]));
  const [confirmation, setConfirmation] = useState('');
  const [expandedBank, setExpandedBank] = useState<string | null>(null);
  const [arrivalBank, setArrivalBank] = useState<string | null>(null);
  const profile = useQuery(profileQuery(client));
  const userId = session?.user.id;
  const householdId = profile.isSuccess && profile.data.id === userId ? profile.data.household_id : undefined;
  const visibleItems = householdId ? items.data?.filter((item) => item.household_id === householdId) : undefined;
  const connectionLabels = bankConnectionLabels(visibleItems ?? [], userId);
  const unavailableDraftIds = items.isSuccess && visibleItems && userId
    ? Object.entries(phoneDrafts).flatMap(([id, draft]) =>
      draft?.item.owner_user_id === userId && !visibleItems.some((item) => sameSettingsConnection(draft.item, item)) ? [id] : [])
    : [];
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const incoming = focused && topic === 'connections' && userId && !busy ? bankConnectionIntent.read(userId) : undefined;
  const unavailable = profile.isError || profile.isPaused || items.isError || items.isPaused;
  const settled = !unavailable && !!householdId && items.isSuccess && !items.isFetching && !items.isPlaceholderData;
  const incomingBank = settled && incoming?.householdId === householdId
    ? visibleItems?.find((item) => item.id === incoming?.itemId && item.owner_user_id === userId)?.id
    : undefined;
  const displayedBank = incoming ? incomingBank : expandedBank;
  const bankTarget = incomingBank ?? (!incoming && arrivalBank === expandedBank && visibleItems?.some((item) => item.id === arrivalBank)
    ? arrivalBank : null);
  // Let Settings focus the selected disclosure after a pending read settles.
  const waitingForBankTarget = Boolean(incoming && !settled && !unavailable);

  async function readSavedConnections(signal?: AbortSignal) {
    const refreshed = await refetchItems({ cancelRefetch: Boolean(signal) });
    if (signal?.aborted || !isCurrentSession() || !refreshed.isSuccess || refreshed.isPaused || refreshed.isPlaceholderData ||
        refreshed.data.some((item) => item.household_id !== householdId)) throw new Error('Could not verify saved connections.');
    return refreshed.data;
  }

  const exchangeBusy = plaidExchangeReviewBusy(exchangeReview);
  const checkedAvailability = checked && checked.review === exchangeReview ? checked.availability : undefined;
  const setupPaused = enrollmentPaused || Boolean(unavailableReview) || checkedAvailability === 'unavailable';
  const pausedReview = setupPaused && !!exchangeReview;
  const awaitingConfirmation = exchangeReview?.phase === 'awaiting-confirmation';
  const reviewingIssuance = exchangeReview?.phase === 'link-issuance-review';
  useLayoutEffect(() => {
    confirmationView.current = focused && topic === 'connections' && exchange ? {} : null;
    return () => { confirmationView.current = null; };
  }, [exchange, focused, topic]);

  async function retryBankConfirmation() {
    const view = confirmationView.current;
    const maySend = () => {
      const lock = device?.getSnapshot();
      return Boolean(view && confirmationView.current === view && navigation.isFocused() && isCurrentSession() &&
        !setupPaused && !exchange?.isEnrollmentPaused() && !exchange?.readUnavailableReview() &&
        (!lock || (lock.appState === 'active' && !deviceLockCoversSession(lock, userId ?? null))));
    };
    if (!exchangeReview || !awaitingConfirmation || busy || checkingExchangeRef.current || !maySend()) return;
    setCheckedExchange(null);
    setExchangeCheckError(null);
    if (await retryConfirmation(exchangeReview, maySend) && maySend()) {
      setConfirmation('Your bank connection was saved. Use Refresh banks to import available accounts and activity.');
    }
  }

  async function checkExchange() {
    if (!exchange || exchangeBusy || exchange.read() !== exchangeReview ||
        checkingExchangeRef.current === exchange || !householdId || items.isFetching || !isCurrentSession()) return;
    const generation = checkGeneration.current;
    const sameCheck = () => checkGeneration.current === generation && isCurrentSession();
    const previousAvailability = exchange.beginReviewAvailabilityCheck(exchangeReview);
    checkingExchangeRef.current = exchange;
    setCheckingExchange(exchange);
    setCheckedExchange(null);
    setExchangeCheckError(null);
    try {
      const status = await checkExchangeStatus();
      if (!sameCheck() || exchange.read() !== exchangeReview) return;
      if (status === 'legacy') {
        setExchangeCheckError({ store: exchange, message: 'This version of the bank service cannot check an interrupted connection. You can still review saved connections.' });
        return;
      }
      const review = exchange.observe(exchangeReview, status);
      if (review === undefined) return;
      const revision = exchange.getRevision();
      const recordAvailability = review === exchangeReview ? previousAvailability : exchange.beginReviewAvailabilityCheck(review);
      // The status check can find an unfinished attempt while setup is held.
      // A separate, read-only availability check keeps Sandbox setup reachable.
      const [refreshed, availability] = await Promise.all([
        readSavedConnections(),
        status === 'none' ? undefined : checkAvailability?.().catch(() => undefined),
      ]);
      if (!sameCheck() || exchange.read() !== review || exchange.getRevision() !== revision) return;
      if (navigation.isFocused()) recordAvailability?.(availability?.availability);
      const saved = availability?.availability === 'available' && !exchange.isEnrollmentPaused() && !exchange.readUnavailableReview() &&
        status === 'pending' && (review?.phase === 'pending' || review?.phase === 'link-issuance-review')
        ? { store: exchange, review, revision, snapshot: bankConnectionSnapshot(refreshed) } : null;
      setCheckedExchange({ store: exchange, review, status, availability: availability?.availability, saved });
    } catch {
      if (sameCheck()) setExchangeCheckError({ store: exchange, message: 'Could not check the latest bank connection. Try checking again.' });
    } finally {
      if (checkingExchangeRef.current === exchange && checkGeneration.current === generation) {
        checkingExchangeRef.current = undefined;
        setCheckingExchange(undefined);
      }
    }
  }

  useLayoutEffect(() => {
    checkGeneration.current++;
    checkingExchangeRef.current = undefined;
    setCheckingExchange(undefined);
    setCheckedExchange(null);
    setExchangeCheckError(null);
    return () => { checkGeneration.current++; };
  }, [exchange]);

  useLayoutEffect(() => {
    if (focused && topic === 'connections') void refetchItems({ cancelRefetch: false });
  }, [focused, refetchItems, topic]);

  useLayoutEffect(() => {
    if (!focused || topic !== 'connections') {
      setArrivalBank(null);
      return;
    }
    if (!incoming || (!settled && !unavailable)) return;
    bankConnectionIntent.consume(incoming);
    setArrivalBank(incomingBank ?? null);
    setExpandedBank(incomingBank ?? null);
  }, [focused, incoming, incomingBank, settled, topic, unavailable]);

  const showOwnerDetails = focused && settled && items.isFetchedAfterMount && !profile.isFetching &&
    !profile.isPlaceholderData && isCurrentSession();
  function canCheckCurrentBalance(item: BankConnection) {
    const monitor = access?.monitor;
    const current = monitor?.getSnapshot();
    const lock = device?.getSnapshot();
    if (!showOwnerDetails || !verifiedStatus || progress.isFetching || busy || !householdId || !userId ||
        !navigation.isFocused() || !isCurrentSession() || displayedBank !== item.id || topic === 'connect' ||
        !access?.managed || current?.cache !== queries || current.status !== 'ready' || current.revision !== access.revision ||
        monitor?.lastVerifiedHousehold() !== householdId ||
        (Platform.OS === 'web' && typeof document !== 'undefined' && document.visibilityState !== 'visible') ||
        (lock && (lock.appState !== 'active' || deviceLockCoversSession(lock, userId)))) return false;
    if (item.owner_user_id !== userId || item.household_id !== householdId || item.plaid_environment !== 'production' ||
        item.status !== 'good' || item.error_code !== null || !item.institution_name?.trim() || pendingModes.has(item.id) ||
        (item.consent_expires_at && !(Date.parse(item.consent_expires_at) > Date.now()))) return false;
    function stillVerified(key: readonly unknown[], data: unknown) {
      const read = queries.getQueryState(key);
      return read?.status === 'success' && read.fetchStatus === 'idle' && !read.isInvalidated && read.data === data;
    }
    return stillVerified(queryKeys.profile, profile.data) && stillVerified(itemsKey, items.data) &&
      stillVerified(disconnectProgressKey, progress.data);
  }
  const canSync = verifiedStatus && !!visibleItems?.some((item) => item.owner_user_id === userId && !pendingModes.has(item.id));
  const listUnavailable = items.isError || items.isPaused;
  const verifiedHousehold = householdId && !profile.isPaused && !profile.isPlaceholderData;
  // Status and removal of an existing Bridge grant are independent of a
  // Plaid review. Keep setup, preview and the import handoff separate.
  const canManageBridge = !!verifiedHousehold && focused && !busy && !exchangeBusy;
  const independentImport = (!exchangeReview || ((enrollmentPaused || unavailableReview) && verifiedHousehold)) &&
    (topic !== 'connections' || (listUnavailable && verifiedHousehold && !checkingExchange));
  const canImport = !busy && !exchangeBusy && (independentImport || (settled && items.isFetchedAfterMount));
  function importStatement(opener: unknown, href: Href = '/import') {
    if (!canImport || !navigation.isFocused() || !isCurrentSession() || (exchange?.read() ?? null) !== exchangeReview ||
        (unavailableReview && exchange?.readUnavailableReview() !== unavailableReview) ||
        (exchange?.isEnrollmentPaused() && exchange.read() && !pausedReview) ||
        (listUnavailable && checkingExchangeRef.current)) return;
    if (href === simplefinImportHref && (exchangeReview || checkingExchangeRef.current)) return;
    openModal(href, opener, () => connectionsHeading.current);
  }
  function importFromBank(opener: unknown) {
    if (!exchangeReview && !checkingExchangeRef.current) importStatement(opener);
  }
  const refresh = useAccountRefresh(canSync, householdId);
  return (
    <View className="gap-3">
      <Text className="px-1 text-sm leading-5 text-ink-600 dark:text-ink-400">Manual tracking and statement imports are free.</Text>
      <PlaidConnectionFeedback />
      <PlaidActivityReviews fallback={() => connectionsHeading.current} />
      {confirmation ? <Text accessibilityLiveRegion="polite" aria-live="polite"
        className="text-sm font-medium text-mint-800 dark:text-mint-300">{confirmation}</Text> : null}
      <RefreshFeedback state={refresh} />
      {items.isSuccess && householdId ? (
        <Card className="overflow-hidden">
          <SettingsDisclosure targetRef={topic === 'connect' ? targetRef : undefined} label={settingsTopics.connect.label} icon={settingsTopics.connect.icon}
            detail={settingsTopics.connect.detail} expanded={topic === 'connect'} disabled={busy}
            onToggle={() => onTopic(topic === 'connect' ? null : 'connect')}>
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
              You can keep tracking accounts manually. New accounts you add here stay private.
            </Text>
            <PlaidConnectOptions primaryLabel="Connect a bank" statementHelp={false} />
          </SettingsDisclosure>
        </Card>
      ) : null}
      <View ref={topic === 'connections' && !bankTarget && !waitingForBankTarget ? targetRef : undefined} tabIndex={-1}>
        <View className="min-h-11 flex-row flex-wrap items-center justify-between gap-2">
          <SettingsHeading ref={connectionsHeading}>Connections</SettingsHeading>
          {canSync ? <Button label={refresh.syncingBanks ? 'Refreshing banks…' : 'Refresh banks'} variant="ghost"
            describedBy={refreshBalanceNoteId} accessibilityHint={Platform.OS === 'web' ? undefined : refreshBalanceNote}
            onPress={refresh.refresh} disabled={busy || refresh.syncingBanks} /> : null}
        </View>
        {canSync ? <Text nativeID={refreshBalanceNoteId} className="text-sm leading-5 text-ink-600 dark:text-ink-400">
          {refreshBalanceNote}
        </Text> : null}
      </View>
      {progress.isError ? <ErrorNotice message="Could not check pending bank disconnections." onRetry={() => void progress.refetch()} /> : null}
      {unavailableDraftIds.length ? (
        <Card className="gap-2 p-4">
          <ErrorNotice message={unavailableDraftIds.length === 1 ? 'A phone draft belongs to a connection you can’t edit here.'
            : `${unavailableDraftIds.length} phone drafts belong to connections you can’t edit here.`} />
          <Button label={unavailableDraftIds.length === 1 ? 'Discard unavailable phone draft' : 'Discard unavailable phone drafts'}
            variant="ghost" disabled={busy} onPress={() => unavailableDraftIds.forEach((id) => onPhoneDraft(id))} />
        </Card>
      ) : null}
      {profile.isError ? <ErrorNotice message="Couldn’t verify your household." onRetry={() => profile.refetch()} />
        : items.isError ? <ErrorNotice message="Couldn’t load bank connections." onRetry={() => items.refetch()} />
        : !visibleItems || items.isPending ? <Card className="p-4"><Skeleton className="h-14 w-full" /></Card>
        : visibleItems.length ? (
          <Card className="overflow-hidden">
            {visibleItems.map((item, index) => (
              <Fragment key={`${item.id}:${item.plaid_environment ?? ''}`}>
                {index ? <Divider /> : null}
                <Bank item={item} label={connectionLabels.get(item.id) ?? 'Bank connection'}
                  pendingMode={pendingModes.get(item.id)} expanded={displayedBank === item.id && topic !== 'connect'} busy={busy}
                  showOwnerDetails={showOwnerDetails && item.owner_user_id === userId}
                  linkedAccountsFallback={() => connectionsHeading.current}
                  refreshing={items.isFetching || progress.isFetching}
                  verifiedStatus={verifiedStatus}
                  canCheckCurrentBalance={() => canCheckCurrentBalance(item)}
                  refreshStatus={refreshStatus}
                  onImport={canImport && !listUnavailable && !exchangeReview && !checkingExchange ? importFromBank : undefined}
                  targetRef={topic === 'connections' && bankTarget === item.id ? targetRef : undefined}
                  phoneDraft={phoneDrafts[item.id]} onPhoneDraft={(draft, expected) => onPhoneDraft(item.id, draft, expected)}
                  onToggle={() => {
                    onTopic(null);
                    setExpandedBank(expandedBank === item.id && topic !== 'connect' ? null : item.id);
                  }}
                  onDisconnected={setConfirmation} timeZone={profile.data?.timezone} />
              </Fragment>
            ))}
          </Card>
        ) : (
          <Text className="px-1 text-sm leading-5 text-ink-600 dark:text-ink-400">No banks connected.</Text>
        )}
      {exchangeReview || topic === 'connections' ? (
        <Card className="gap-2 p-4">
          <SettingsHeading>Review the latest bank connection</SettingsHeading>
          {exchangeReview?.phase !== 'recovering' ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            {exchangeReview?.phase === 'exchanging' ? 'Mintea is checking the result with your bank.'
              : exchangeReview?.phase === 'saved' ? 'The bank connection was saved. Find it above to review its status.'
                : reviewingIssuance ? (checked?.review === exchangeReview && checked.status === 'none'
                  ? 'This check found no unfinished authorization. The earlier attempt may still count toward your household connection limit.'
                  : 'The earlier Link attempt may have used a household connection slot. Check your saved connections before starting again.')
                : awaitingConfirmation ? setupPaused
                  ? 'New live bank connections are paused. Check your saved connections and contact support if the authorization is unfinished.'
                  : 'This connection is unconfirmed. Keep Mintea open and retry here to check or finish the same setup.'
                : pausedReview ? 'New live bank connections are paused. This setup may still count toward a household connection limit. Check your saved connections before adding or importing the same account.'
                  : exchangeReview ? 'Setup may still finish after this check. An unfinished setup may count toward a household connection limit. Review your saved connections before reconnecting or importing the same account.'
                    : checked?.status === 'none' ? 'This check found no evidence of an unfinished attempt. Look for the bank in your saved connections above.'
                      : 'If a bank connection was interrupted, check its latest status and review your saved connections.'}
          </Text> : null}
          {exchangeCheckError && exchangeCheckError.store === exchange ? <ErrorNotice message={exchangeCheckError.message} /> : null}
          {awaitingConfirmation && !setupPaused && topic === 'connections' ? <Button label="Retry this bank connection" variant="primary"
            disabled={busy || !settled || checkingExchange === exchange} onPress={() => void retryBankConfirmation()} /> : null}
          {!exchangeBusy ? <Button label="Check bank connections" variant="secondary"
            disabled={busy || items.isFetching || !householdId} loading={!!exchange && checkingExchange === exchange} onPress={() => void checkExchange()} /> : null}
          {!exchangeBusy && exchangeReview && checkAvailability ? <BankAvailability check={checkAvailability}
            scope={exchangeReview} enrollment={exchange} reviewRequired disabled={busy || !householdId} /> : null}
          <SavedBankAuthorization check={setupPaused ? null : checked?.saved ?? null}
            snapshot={!unavailable && items.isSuccess && !items.isPlaceholderData && visibleItems ? bankConnectionSnapshot(visibleItems) : undefined}
            ready={focused && topic === 'connections' && !busy && checkingExchange !== exchange && !!householdId}
            loadingConnections={items.isFetching} timeZone={profile.data?.timezone} readConnections={readSavedConnections} />
          {!exchangeBusy && !awaitingConfirmation && exchangeReview && checked?.review === exchangeReview &&
            (checked.status === 'none' || (!setupPaused && checkedAvailability === 'available')) ? <Button
            label={checked.status === 'none' ? 'I’ve reviewed the connections' : 'Continue to connect a different bank'} variant="ghost"
            disabled={busy || !settled} onPress={() => {
              if (!settled || checkingExchangeRef.current || !isCurrentSession() || exchange?.read() !== exchangeReview ||
                  (checked.status !== 'none' && (exchange.isEnrollmentPaused() || exchange.readUnavailableReview() || checkedAvailability !== 'available'))) return;
              exchange.acknowledge(exchangeReview, checked.status);
              setCheckedExchange(null);
              if (checked.status !== 'none') onTopic('connect');
            }} /> : null}
        </Card>
      ) : null}
      <Card className="gap-2 p-4">
        <SettingsHeading>Can’t find your bank?</SettingsHeading>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          Download a CSV, OFX, QFX, QBO or CAMT.053 statement from your bank.
        </Text>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{statementAccountGuidance}</Text>
        {exchangeReview ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          Review the unfinished connection before importing a statement for the same account.
        </Text> : null}
        <Button ref={importButton} label="Import statements" variant="secondary" disabled={!canImport}
          onPress={() => importStatement(importButton.current)} />
        {exchangeReview ? (
          <SimplefinConnection key={JSON.stringify([userId, householdId])} managementOnly disabled={!canManageBridge}
            isAccessCurrent={() => canManageBridge && navigation.isFocused() && isCurrentSession()}
            destinations={{ state: 'ready', currencies: [] }} onChoose={() => false} />
        ) : (
          <SimplefinBankOption ref={simplefinButton} allowManagement disabled={!canImport || !!checkingExchange}
            onPress={() => importStatement(simplefinButton.current, simplefinImportHref)} />
        )}
        <BankCoverageRequest />
      </Card>
    </View>
  );
}
