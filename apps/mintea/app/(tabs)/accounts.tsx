import { Fragment, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused, useLocalSearchParams, useNavigation, useRouter, type Href } from 'expo-router';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  accountsQuery, assessConnectionForLaunch, attachInstitutions, bankStatusItemsQuery, filterAccountsForList,
  groupAccounts, groupAccountsByCurrency, isValidTimeZone, matchesAccountSearch, profileQuery, propertiesQuery, propertyAddress,
  reportCurrencyCode, summarizeNetWorth, visibleCreditCards, type AccountWithInstitution,
} from '@mintea/core';

import { ProfileShortcut } from '../../components/AppNavigation';
import { choicePill, segmentLabel } from '../../lib/segmentStyles';
import { searchControlFocus, searchInputFocus } from '../../lib/searchFieldStyles';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { accountChoiceLabel } from '../../lib/accountDisambiguation';
import { useAuth } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import { useBreakpoint } from '../../lib/breakpoints';
import { bankConnectionLabels } from '../../lib/bankConnectionLabels';
import { bankConnectionIntent, bankConnectionsHref } from '../../lib/bankConnectionNavigation';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { verifiedOutcomeAccount, type AccountOutcome } from '../../lib/accountAccess';
import { useAccountOutcome } from '../../lib/accountAccessBoundary';
import { useRouteModal } from '../../lib/routeModal';
import { accountCurrencies, activeCurrency, overviewAccountsMatch } from '../../lib/overview';
import { Badge, Button, Card, Divider, ErrorNotice, IconBadge, IconButton, Loading, Money, PageHeader, Row, Screen } from '../../components/ui';
import { AccountRow } from '../../components/AccountRow';
import { AccountOutcomeNotice } from '../../components/accounts/AccountOutcomeNotice';
import { CombinedNetWorth } from '../../components/accounts/CombinedNetWorth';
import { CardUsageSummary } from '../../components/accounts/CardUsageSummary';
import { FittedAccountBalance } from '../../components/accounts/FittedAccountBalance';
import { PendingMergeDisconnects } from '../../components/PendingMergeDisconnects';
import { RecentManualAccountRecovery } from '../../components/RecentManualAccountRecovery';
import { PlaidConnectionFeedback, PlaidConnectOptions } from '../../components/PlaidConnectOptions';
import { usePlaidExchangeReview } from '../../lib/usePlaidConnect';
import { RefreshFeedback, useAccountRefresh } from '../../components/AccountRefresh';
import { Welcome } from '../../components/overview/Welcome';

const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

function AccountsSummary({ accounts, currency }: { accounts: AccountWithInstitution[]; currency: string }) {
  const { colors } = useTheme();
  const groupColors = {
    cash: colors.accent, investments: '#7F8BDE', realEstate: '#F2B36E',
    otherAssets: '#69B6CF', loans: '#BD87CB', credit: '#CC7E77', otherLiabilities: '#C7AC7A',
  };
  const { fontScale } = useWindowDimensions();
  const nativeScale = Math.max(1, fontScale);
  const web = Platform.OS === 'web';
  const summary = summarizeNetWorth(accounts);
  const included = accounts.filter((account) => account.include_in_net_worth);
  const includesBankBalances = included.some((account) => account.plaid_item_id || account.plaid_account_id);
  const excluded = accounts.length - included.length;
  const hidden = included.filter((account) => account.is_hidden).length;
  const disclosure = [
    hidden ? `Includes ${hidden} hidden ${hidden === 1 ? 'account' : 'accounts'}` : null,
    excluded ? `${excluded} ${excluded === 1 ? 'account' : 'accounts'} excluded` : null,
  ].filter(Boolean).join(' · ');
  const grouped = groupAccounts(included.filter((a) => a.is_asset && a.current_balance_cents > 0));
  const assets = grouped.flatMap((group) => group.totalCents === null ? [] : [{ ...group, totalCents: group.totalCents }]);
  const positive = assets.reduce((total, group) => total + group.totalCents, 0);
  return (
    <Card className="gap-3 px-4 py-3 sm:gap-4 sm:p-6">
      <View className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1 sm:gap-y-2">
        <View className="min-w-0 max-w-full grow gap-0.5 web:basis-[min(100%,14rem)]"
          style={web ? undefined : { flexBasis: 224 * nativeScale }}>
          <Text className="text-sm font-medium text-ink-600 dark:text-ink-400">Net worth · {currency}</Text>
          <FittedAccountBalance cents={summary.netCents} currency={currency} />
        </View>
        <View className="min-w-0 max-w-full grow flex-row flex-wrap gap-x-6 gap-y-2 web:basis-[min(100%,14rem)] sm:gap-x-8"
          style={web ? undefined : { flexBasis: 224 * nativeScale }}>
          {[{ label: 'Assets', amount: summary.assetsCents }, {
            label: (summary.liabilitiesCents ?? 0) > 0 ? 'Net credit' : 'Liabilities', amount: summary.liabilitiesCents === null ? null : Math.abs(summary.liabilitiesCents),
          }].map(({ label, amount }) => (
            <View key={label} className="min-w-0 max-w-full grow gap-0.5 web:basis-[min(100%,6.25rem)]"
              style={web ? undefined : { flexBasis: 100 * nativeScale }}>
              <Text className="text-xs text-ink-600 dark:text-ink-400 sm:text-sm">{label}</Text>
              <FittedAccountBalance cents={amount} currency={currency} size="detail" />
            </View>
          ))}
        </View>
      </View>
      {assets.length > 1 && assets.length === grouped.length && Number.isSafeInteger(positive) ? (
        <View className="gap-2 sm:gap-3">
          <View aria-hidden className="h-2 flex-row gap-0.5 overflow-hidden rounded-full sm:h-2.5">
            {assets.map((group) => <View key={group.key}
              style={{ backgroundColor: groupColors[group.key], flex: group.totalCents / positive }} />)}
          </View>
          <View className="flex-row flex-wrap gap-x-3 gap-y-1 sm:gap-x-5">
            {assets.map((group) => (
              <View key={group.key} className="flex-row items-center gap-1.5 sm:gap-2">
                <View className="h-2 w-2 rounded-full sm:h-2.5 sm:w-2.5" style={{ backgroundColor: groupColors[group.key] }} />
                <Text className="text-xs text-ink-600 dark:text-ink-400 sm:text-sm">
                  {group.label} {group.totalCents / positive < 0.001 ? '<0.1' : (group.totalCents * 100 / positive).toFixed(1)}%
                </Text>
              </View>
            ))}
          </View>
          {positive !== summary.assetsCents ? <Text className="text-xs text-ink-500 dark:text-ink-400">Percentages use positive asset balances only.</Text> : null}
        </View>
      ) : null}
      {disclosure ? (
        <Text className="text-xs leading-4 text-ink-600 dark:text-ink-400 sm:text-sm">{disclosure}</Text>
      ) : null}
      {includesBankBalances ? (
        <Text className="text-xs leading-4 text-ink-600 dark:text-ink-400 sm:text-sm">Uses the last available bank balances.</Text>
      ) : null}
    </Card>
  );
}

function CreditCenterLink({ link, onPress }: { link: RefObject<View | null>; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Card className="overflow-hidden">
      <Row ref={link} onPress={onPress}>
        <View className="h-11 w-11 items-center justify-center rounded-2xl bg-mint-50 dark:bg-mint-950">
          <Ionicons aria-hidden accessible={false} name="shield-checkmark-outline" size={21} color={colors.accent} />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50">Credit center</Text>
          <Text className="text-sm text-ink-600 dark:text-ink-300">Private score history and official report links</Text>
        </View>
        <Ionicons aria-hidden accessible={false} name="chevron-forward" size={17} color={colors.textMuted} />
      </Row>
    </Card>
  );
}

function AddAccounts() {
  const openModal = useRouteModal();
  const { enrollmentPaused, review, store } = usePlaidExchangeReview();
  const pausedReview = enrollmentPaused && !!review;
  const canAdd = () => !store?.isEnrollmentPaused() || !store.read() || (pausedReview && store.read() === review);
  const manual = useRef<View>(null);
  const property = useRef<View>(null);
  const csv = useRef<View>(null);
  const heading = useRef<Text>(null);
  return (
    <Card className="gap-4 p-5">
      <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Add an account</Text>
      {pausedReview ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Review Bank connections before adding or importing the same bank account. For other accounts, you can continue here.
      </Text> : null}
      <View className="gap-2">
        <Button ref={manual} label="Add manual account"
          onPress={() => { if (canAdd()) openModal('/account/new', manual.current, () => heading.current); }} />
        <Button ref={csv} variant="secondary" label="Import statements"
          onPress={() => { if (canAdd()) openModal('/import', csv.current, () => heading.current); }} />
      </View>
      <View className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
        <PlaidConnectOptions primaryLabel="Connect a bank" primaryVariant="secondary" hasManualActions />
        <Button ref={property} variant="ghost" label="Add real estate" onPress={() => openModal('/account/new-property', property.current, () => heading.current)} />
      </View>
    </Card>
  );
}

export default function Accounts() {
  const { client, session, mfaStatus } = useAuth();
  const focused = useIsFocused();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const navigation = useNavigation<{ setParams(next: { fromOverview?: string; reviewRemoved?: string; reviewHidden?: string }): void }>();
  const router = useRouter();
  const openModal = useRouteModal();
  const heading = useRef<Text>(null);
  const scroll = useRef<ScrollView>(null);
  const accountRows = useRef(new Map<string, View>());
  const { currency: choice, fromOverview, reviewRemoved, reviewHidden } = useLocalSearchParams<{
    currency?: string; fromOverview?: string; reviewRemoved?: string; reviewHidden?: string;
  }>();
  const { colors } = useTheme();
  const { width, isCompact } = useBreakpoint();
  const desktop = width >= 1160;
  const [hideZero, setHideZero] = useState(false);
  const [search, setSearch] = useState('');
  const searchInput = useRef<TextInput>(null);
  const [groupByBank, setGroupByBank] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [adding, setAdding] = useState(false);
  const [showSetupAfter, setShowSetupAfter] = useState<AccountOutcome | null>(null);
  const { outcome, revision } = useAccountOutcome();
  const profile = useQuery(profileQuery(client));
  const accounts = useQuery(accountsQuery(client));
  const readerId = session?.user.id;
  const properties = useQuery(propertiesQuery(client));
  const householdId = !profile.isError && !profile.isPaused && !profile.isPlaceholderData && profile.data?.id === readerId
    ? profile.data?.household_id : undefined;
  const institutions = useQuery(bankStatusItemsQuery(client, readerId, householdId));
  const visibleItems = readerId && householdId && !institutions.isPlaceholderData
    ? (institutions.data ?? []).filter((item) => item.household_id === householdId) : [];
  const connections = visibleItems.filter((item) => item.owner_user_id === readerId);
  const hasOwnedBanks = Boolean(householdId && (connections.length > 0 ||
    accounts.data?.some((a) => a.plaid_item_id && a.owner_user_id === readerId)));
  const sync = useAccountRefresh(hasOwnedBanks, householdId);
  const { refreshing, syncingBanks, reloading, reload, refresh } = sync;
  const creditLink = useRef<View>(null);
  const creditTarget = useCallback(() => creditLink.current ?? undefined, []);
  const creditFocus = useEvidenceFocus(readerId ?? '', accounts.isFetched, heading, creditTarget);
  const openCredit = () => {
    if (Platform.OS !== 'web') creditFocus.remember('credit');
    openModal('/credit', creditLink.current, () => creditLink.current ?? heading.current);
  };
  const accountQualifiers = useAccountDisambiguation(accounts.data, readerId, householdId, visibleItems);
  const verifiedAccounts = accounts.isSuccess && !accounts.isPaused && !accounts.isPlaceholderData ? accounts.data : undefined;
  const waitingForRecovery = outcome?.kind === 'recovery' && outcome.viewer === readerId && outcome.householdId === householdId &&
    revision >= outcome.revision && revision <= outcome.revision + 1 && !verifiedOutcomeAccount(outcome, verifiedAccounts, readerId, revision);
  const recoveryCheck = waitingForRecovery ? {
    checking: accounts.isFetching && !accounts.isPaused,
    offline: !online || accounts.isPaused,
    retry: () => { void accounts.refetch({ cancelRefetch: false }); },
  } : undefined;
  const consumeReviewRoute = useCallback(() => navigation.setParams({ reviewRemoved: undefined }), [navigation]);
  const onOpenFromSearch = focused && reviewRemoved === '1' ? consumeReviewRoute : undefined;
  const reviewHiddenAccounts = reviewHidden === '1';
  const hiddenAccountsReady = reviewHiddenAccounts && Boolean(verifiedAccounts && !accounts.isFetching && householdId && profile.data &&
    !profile.isFetching && mfaStatus === 'ready' && overviewAccountsMatch(readerId ?? null, profile.data, verifiedAccounts));
  const recentRemovals = !waitingForRecovery && readerId && householdId ? (
    <RecentManualAccountRecovery key={`${readerId}:${householdId}`} client={client} readerId={readerId} householdId={householdId}
      returnFocusRef={heading} onOpenFromSearch={onOpenFromSearch} />
  ) : null;

  useLayoutEffect(() => {
    if (!focused || (fromOverview !== '1' && !reviewHiddenAccounts) || (reviewHiddenAccounts && !hiddenAccountsReady)) return;
    // A retained search can show results in other currencies. Start the
    // requested balance view at its summary and consume the one-time shortcut.
    setSearch('');
    if (reviewHiddenAccounts) setShowHidden(true);
    scroll.current?.scrollTo({ y: 0, animated: false });
    navigation.setParams(reviewHiddenAccounts ? { fromOverview: undefined, reviewHidden: undefined } : { fromOverview: undefined });
  }, [focused, fromOverview, hiddenAccountsReady, navigation, reviewHiddenAccounts]);

  const profileLink = isCompact ? <ProfileShortcut placement="header" current="accounts" /> : null;
  const pendingAccounts = (contents: React.ReactNode) => (
    <Screen scroll maxWidth="6xl">
      <PageHeader title="Accounts" titleRef={heading} compact={isCompact} action={profileLink} />
      {contents}
    </Screen>
  );

  if (onOpenFromSearch && !householdId) {
    if (profile.isPending && !profile.isPaused) return pendingAccounts(<Loading label="Checking household access…" />);
    return pendingAccounts(<ErrorNotice message="Could not verify household access for account recovery."
      onRetry={() => profile.refetch()} />);
  }

  if (recoveryCheck && householdId && !accounts.data?.length) {
    const showSetup = showSetupAfter === outcome;
    return (
      <Welcome householdId={householdId} page="Accounts" nextFocus={heading} headerAction={profileLink} firstAccount={false} showSetup={showSetup}
        recovery={<AccountOutcomeNotice heading={heading} viewer={readerId} recoveryCheck={{
          ...recoveryCheck, setup: { expanded: showSetup, toggle: () => setShowSetupAfter(showSetup ? null : outcome) },
        }} />}>
        <View className="mt-4"><CreditCenterLink link={creditLink} onPress={openCredit} /></View>
      </Welcome>
    );
  }

  if (accounts.isPaused && !accounts.data?.length) {
    return pendingAccounts(<ErrorNotice message="Reconnect to load accounts." onRetry={() => accounts.refetch()} />);
  }
  if (accounts.isPending) return pendingAccounts(<Loading label="Loading accounts…" />);
  if ((accounts.isError && !accounts.data?.length) || !accounts.data) {
    return pendingAccounts(<ErrorNotice message="Your accounts couldn’t load." onRetry={() => accounts.refetch()} />);
  }
  if (!accounts.data.length) {
    if (profile.isPaused) return pendingAccounts(<ErrorNotice message="Reconnect to check household settings." onRetry={() => profile.refetch()} />);
    if (profile.isPending) return pendingAccounts(<Loading label="Checking household settings…" />);
    if (!readerId || !householdId) return pendingAccounts(<ErrorNotice message="Your household settings couldn’t be verified." onRetry={() => profile.refetch()} />);
    return (
      <RecentManualAccountRecovery key={`${readerId}:${householdId}`} client={client} readerId={readerId} householdId={householdId}
        returnFocusRef={heading} onOpenFromSearch={onOpenFromSearch} renderEmptyAccounts={(recovery, firstAccount) => (
          <Welcome householdId={householdId} page="Accounts" nextFocus={heading} headerAction={profileLink} recovery={recovery} firstAccount={firstAccount}>
            <View className="mt-4"><CreditCenterLink link={creditLink} onPress={openCredit} /></View>
          </Welcome>
        )} />
    );
  }

  const addresses = new Map((properties.data ?? []).map((item) => [item.account_id, propertyAddress(item)]));
  const active = accounts.data.filter((account) => account.deleted_at === null && !account.merged_into_account_id);
  const eligible = active.flatMap((account) => {
    const code = reportCurrencyCode(account.currency);
    if (!code) return [];
    return [code === account.currency ? account : { ...account, currency: code }];
  });
  const incomplete = active.length !== eligible.length;
  const currencies = accountCurrencies(eligible);
  const combined = currencies.length > 1 && choice === 'combined';
  const currency = activeCurrency(currencies, choice ?? null, profile.data?.currency ?? 'USD');
  const allAccounts = attachInstitutions(eligible, visibleItems);
  const selected = combined ? allAccounts : allAccounts.filter((account) => account.currency === currency);
  const cardScope = readerId && householdId && profile.isSuccess && !profile.isPlaceholderData &&
    isValidTimeZone(profile.data.timezone) && mfaStatus === 'ready'
    ? { readerId, householdId, timezone: profile.data.timezone } : null;
  const cards = cardScope ? visibleCreditCards(selected, cardScope) : [];
  const cardUsageReady = focused && online && !refreshing && accounts.isSuccess && !accounts.isFetching &&
    !accounts.isPaused && !accounts.isPlaceholderData && !profile.isFetching;
  const searchTerms = search.trim().toLocaleLowerCase('en-US').split(/\s+/).filter(Boolean);
  const acrossCurrencies = Boolean(searchTerms.length && !combined && currencies.length > 1 && readerId && householdId &&
    mfaStatus === 'ready' && profile.isSuccess && !profile.isPlaceholderData &&
    accounts.isSuccess && !accounts.isPaused && !accounts.isPlaceholderData);
  const canRead = (account: AccountWithInstitution) => account.household_id === householdId &&
    (account.owner_user_id === readerId || account.visibility === 'family');
  const searchRows = acrossCurrencies ? allAccounts.filter(canRead) : selected;
  const listed = filterAccountsForList(searchRows);
  const zeros = listed.filter((account) => account.current_balance_cents === 0).length;
  const hidden = searchRows.filter((account) => account.is_hidden && canRead(account));
  const matches = (account: AccountWithInstitution) => searchTerms.every((term) =>
    matchesAccountSearch(account, term, addresses.get(account.id)) ||
    accountQualifiers.get(account.id)?.toLocaleLowerCase('en-US').includes(term));
  const showing = filterAccountsForList(searchRows, hideZero).filter(matches);
  const matchingHidden = hidden.filter(matches);
  const hiddenMatches = showHidden ? matchingHidden : [];
  const canGroup = (acrossCurrencies ? listed : selected).some((account) => account.institution?.name);
  const byBank = canGroup && groupByBank;
  const multipleListCurrencies = combined || acrossCurrencies;
  const groups = groupAccountsByCurrency(showing, multipleListCurrencies ? currencies : [currency], byBank);
  const matchCount = showing.length + hiddenMatches.length;
  const zeroBalancesFiltered = hideZero && zeros > 0;
  const listFilteredEmpty = !searchTerms.length && matchCount === 0 && (hidden.length > 0 || zeroBalancesFiltered);
  const connectionLabels = bankConnectionLabels(visibleItems, readerId);
  const connectionHealth = connections.map((item) => ({
    item, health: assessConnectionForLaunch(item, new Date()),
    label: connectionLabels.get(item.id) ?? (item.institution_name || 'Bank connection'),
  }));
  const retry = () => { void profile.refetch(); void accounts.refetch(); void institutions.refetch(); void properties.refetch(); };
  function openAccount(id: string, opener: unknown, returnTarget?: () => View | null) {
    openModal({ pathname: '/account/[id]', params: { id } }, opener, () =>
      returnTarget?.() ?? accountRows.current.get(id) ?? heading.current ??
      (Platform.OS === 'web' ? document.getElementById('mintea-content') : null));
  }
  const rows = (items: AccountWithInstitution[]) => (
    <Card className="overflow-hidden py-1">
      {items.map((account, index) => (
        <View key={account.id}>
          {index > 0 ? <Divider /> : null}
          <AccountRow account={account} label={accountChoiceLabel(account, accountQualifiers)} subtitle={addresses.get(account.id)}
            ref={Platform.OS === 'web' ? (node) => {
              if (node) accountRows.current.set(account.id, node);
              else accountRows.current.delete(account.id);
            } : undefined}
            onPress={(event) => openAccount(account.id, event.currentTarget)} />
        </View>
      ))}
    </Card>
  );
  const accountActions = (
    <View className="max-w-full flex-row flex-wrap items-center gap-2">
      {!desktop ? <Button label="Add account" variant={isCompact ? 'primary' : 'secondary'} expanded={adding}
        className="px-3" onPress={() => setAdding((open) => !open)} /> : null}
      {hasOwnedBanks ? <Button label={syncingBanks ? 'Refreshing banks…' : 'Refresh banks'}
        variant="secondary" onPress={refresh} disabled={syncingBanks} />
        : <IconButton onPress={reload} name="refresh" label="Refresh accounts" disabled={reloading} />}
    </View>
  );
  const creditTools = (
    <Fragment key="credit-tools">
      {!desktop ? <CreditCenterLink link={creditLink} onPress={openCredit} /> : null}
      {cardScope && cards.length ? (
        <CardUsageSummary key={JSON.stringify([cardScope.readerId, cardScope.householdId])}
          client={client} cards={cards} scope={cardScope} qualifiers={accountQualifiers}
          ready={cardUsageReady} onRetry={() => { void accounts.refetch(); }}
          onOpenCard={(id, event, returnTarget) => openAccount(id, event.currentTarget, returnTarget)} />
      ) : null}
    </Fragment>
  );
  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView ref={scroll} contentContainerClassName="pb-16" keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={reloading} onRefresh={reload} tintColor={colors.accent} />}>
        <View className="w-full max-w-[1272px] self-center sm:px-3 lg:px-5">
          <PageHeader title="Accounts" titleRef={heading} compact={isCompact}
            action={profileLink ?? accountActions} />
          {isCompact ? <View className="mx-4 mb-3">{accountActions}</View> : null}
          {adding && !desktop ? <View className="mx-4 mb-4"><AddAccounts /></View> : null}
          <View className="mx-4">
            <PendingMergeDisconnects />
            <AccountOutcomeNotice heading={heading} accounts={verifiedAccounts} viewer={readerId} recoveryCheck={recoveryCheck} />
            <PlaidConnectionFeedback />
            <RefreshFeedback state={sync} />
            {recentRemovals}
          </View>
          {accounts.isError || accounts.isPaused || institutions.isError || properties.isError ? (
            <ErrorNotice message="Some details couldn’t refresh. Account balances may be out of date." onRetry={retry} />
          ) : null}
          <View className={`gap-5 px-4 ${desktop ? 'flex-row' : ''}`}>
            <View className={`min-w-0 ${isCompact ? 'gap-3' : 'gap-5'} ${desktop ? 'flex-[1.9]' : ''}`}>
              {incomplete ? (
                <ErrorNotice message="Some accounts have an invalid currency. They’re omitted from the list until the currency can be verified." onRetry={retry} />
              ) : null}
              {currencies.length > 1 ? (
                <View accessibilityRole="radiogroup" accessibilityLabel="Account currency" className="flex-row flex-wrap gap-2"
                  {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
                  {[...currencies, 'combined'].map((code) => {
                    const checked = combined ? code === 'combined' : currency === code;
                    return (
                      <Pressable accessibilityRole="radio" aria-checked={checked} key={code}
                        accessibilityState={{ checked }} tabIndex={Platform.OS === 'web' ? (checked ? 0 : -1) : undefined}
                        onPress={() => router.setParams({ currency: code })}
                        className={`${choicePill(checked)} gap-1.5 px-3.5 sm:px-5`}>
                        {code === 'combined' ? <Ionicons name="globe-outline" size={16} color={checked ? colors.onPrimary : colors.textMuted}
                          aria-hidden accessible={false} /> : null}
                        <Text className={`min-w-0 shrink text-center text-sm font-semibold web:[overflow-wrap:anywhere] ${segmentLabel(checked)}`}>
                          {code === 'combined' ? 'All currencies' : code}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
              {combined ? (
                profile.isPaused || profile.isError || accounts.isPaused || accounts.isError || incomplete
                  ? <ErrorNotice message="Check your connection and account details to see a combined estimate." onRetry={retry} />
                  : profile.isPending ? <Loading label="Checking household settings…" />
                  : !profile.data || profile.data.id !== session?.user.id || !isValidTimeZone(profile.data.timezone)
                    ? <ErrorNotice message="Your household settings couldn’t be verified." onRetry={retry} />
                    : <CombinedNetWorth key={profile.data.id} accounts={active} profile={profile.data} />
              ) : selected.length ? <AccountsSummary accounts={selected} currency={currency} /> : null}
              {!isCompact ? creditTools : null}
              <View className="gap-2">
                <View className="flex-row flex-wrap items-center gap-2">
                  <View className="min-h-11 min-w-[144px] flex-1 flex-row items-center gap-2 rounded-xl border border-field-outline bg-white pl-3 pr-1 focus-within:border-mint-600 dark:bg-ink-900 dark:focus-within:border-mint-300">
                    <Ionicons name="search-outline" size={18} color={colors.textMuted} aria-hidden accessible={false} />
                    <TextInput ref={searchInput} accessibilityLabel="Search accounts" value={search} onChangeText={setSearch}
                      autoCapitalize="none" autoCorrect={false} maxLength={120} returnKeyType="search"
                      placeholder={width < 390 && hidden.length ? 'Search' : 'Search accounts'} placeholderTextColor={colors.textMuted}
                      className={`min-h-11 min-w-0 flex-1 rounded-lg bg-white px-1 py-1 text-base text-ink-900 dark:bg-ink-900 dark:text-ink-50 ${searchInputFocus}`} />
                    {search ? <Pressable accessibilityRole="button" accessibilityLabel="Clear account search"
                      onPress={() => { setSearch(''); searchInput.current?.focus(); }}
                      className={`h-[44px] w-[44px] shrink-0 items-center justify-center rounded-lg android:h-[48px] android:w-[48px] ${searchControlFocus}`}>
                      <Ionicons name="close-circle" size={17} color={colors.textMuted} accessible={false} aria-hidden />
                    </Pressable> : null}
                  </View>
                  {hidden.length ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={`${showHidden ? 'Conceal' : 'Show'} hidden accounts (${hidden.length})`}
                      accessibilityState={{ expanded: showHidden }} aria-expanded={showHidden} onPress={() => setShowHidden(!showHidden)}
                      className={`min-h-11 max-w-full flex-row items-center gap-1.5 rounded-xl border ios:min-h-[44px] android:min-h-[48px] px-2.5 focus-visible:ring-2 focus-visible:ring-mint-500 ${showHidden
                        ? 'border-mint-300 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                        : 'border-ink-200 bg-white hover:bg-ink-100 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800'}`}>
                      <Ionicons name={showHidden ? 'eye-outline' : 'eye-off-outline'} size={16} aria-hidden accessible={false} color={showHidden ? colors.accent : colors.textMuted} />
                      <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">Hidden · {hidden.length}</Text>
                    </Pressable>
                  ) : null}
                </View>
                {canGroup || zeros ? <View className="flex-row flex-wrap gap-2">
                  {canGroup ? <Pressable accessibilityRole="button" accessibilityState={{ selected: byBank }} aria-pressed={byBank}
                    onPress={() => setGroupByBank((group) => !group)}
                    className="min-h-11 max-w-full flex-row items-center gap-1.5 rounded-xl border ios:min-h-[44px] android:min-h-[48px] border-ink-200 bg-white px-3 hover:bg-ink-100 focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800">
                    <Ionicons aria-hidden name={byBank ? 'checkbox' : 'square-outline'} size={17} color={byBank ? colors.accent : colors.textMuted} accessible={false} />
                    <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">Group by bank</Text>
                  </Pressable> : null}
                  {zeros ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={`${hideZero ? 'Show' : 'Hide'} zero balances (${zeros})`}
                      onPress={() => setHideZero(!hideZero)}
                      className="min-h-11 max-w-full justify-center rounded-xl bg-ink-100 ios:min-h-[44px] android:min-h-[48px] px-3 hover:bg-ink-200 focus-visible:ring-2 focus-visible:ring-mint-500 dark:bg-ink-800">
                      <Text className="text-sm font-medium text-ink-700 dark:text-ink-200">{hideZero ? 'Show' : 'Hide'} zero balances ({zeros})</Text>
                    </Pressable>
                  ) : null}
                </View> : null}
                {search.trim() ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                  {matchCount === 0 ? 'No visible matches.' : `${matchCount} matching ${matchCount === 1 ? 'account' : 'accounts'}.`}
                  {!showHidden && matchingHidden.length ? ` ${matchingHidden.length} hidden. Select Hidden to view.` : ''}
                  {hideZero && listed.some((account) => account.current_balance_cents === 0 && matches(account)) ? ' Show zero balances for more matches.' : ''}
                  {multipleListCurrencies ? ' All currencies searched.' : ''}
                </Text> : null}
              </View>
              {listFilteredEmpty ? (
                <Text role="status" accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                  No accounts are shown.
                  {hidden.length > 0 ? ' Select Hidden to view hidden accounts.' : ''}
                  {zeroBalancesFiltered ? ' Select Show zero balances to include zero-balance accounts.' : ''}
                </Text>
              ) : null}
              {hiddenMatches.length ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Hidden accounts</Text>
                  <Text className="text-sm text-ink-500 dark:text-ink-400">Open an account to make it visible again.</Text>
                  {rows(hiddenMatches)}
                </View>
              ) : null}
              {groups.map((group) => (
                <View key={group.key} className="gap-2">
                  <View className="flex-row flex-wrap items-center justify-between gap-2 px-1">
                    <Text accessibilityRole="header" aria-level={2} className="max-w-full text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50">{group.label}{multipleListCurrencies ? ` · ${group.currency}` : ''}</Text>
                    <View className="max-w-full flex-row flex-wrap items-center gap-1.5">
                      {byBank ? <Text className="text-xs text-ink-600 dark:text-ink-400">Net</Text> : null}
                      <Money cents={group.totalCents} currency={group.currency} size="sm" />
                    </View>
                  </View>
                  {rows(group.accounts)}
                </View>
              ))}
              {isCompact ? creditTools : null}
            </View>
            <View className={`min-w-0 gap-5 ${desktop ? 'flex-1' : ''}`}>
              {desktop ? <AddAccounts /> : null}
              {desktop ? <CreditCenterLink link={creditLink} onPress={openCredit} /> : null}
              {connectionHealth.length ? (
                <Card className="overflow-hidden py-2">
                  <Text accessibilityRole="header" aria-level={2} className="p-4 text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Bank connections</Text>
                  {connectionHealth.map(({ item, health, label }) => (
                    <Row onPress={() => {
                      if (readerId && householdId && item.household_id === householdId && item.owner_user_id === readerId) {
                        bankConnectionIntent.remember({ userId: readerId, householdId }, item.id);
                      } else bankConnectionIntent.clear();
                      router.navigate(bankConnectionsHref);
                    }} key={item.id}>
                      <View className="min-w-0 flex-1 gap-1">
                        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                        <Text className="text-xs leading-4 text-ink-500 dark:text-ink-400">{health.detail}</Text>
                      </View>
                      <Badge label={health.label} tone={health.severity === 'ok' ? 'accent' : 'warning'} />
                    </Row>
                  ))}
                </Card>
              ) : null}
              <Card className="overflow-hidden py-2">
                {[
                  { label: 'Investment holdings', route: '/holdings', icon: 'pie-chart-outline' },
                  { label: 'Import transactions', route: '/import', icon: 'cloud-upload-outline' },
                  { label: 'Export your data', route: '/export', icon: 'download-outline' },
                  { label: 'Review duplicates', route: '/account/duplicates', icon: 'copy-outline' },
                ].map(({ label, route, icon }) => (
                  <Row key={route} onPress={(event) => openModal(route === '/holdings'
                    ? { pathname: '/holdings', params: combined ? {} : { currency } } : route as Href, event.currentTarget, () => heading.current)}>
                    <IconBadge tone="neutral" size={36} name={icon as keyof typeof Ionicons.glyphMap} />
                    <Text className="flex-1 text-sm font-medium text-ink-900 dark:text-ink-100">{label}</Text>
                    <Ionicons aria-hidden accessible={false} name="chevron-forward" size={16} color={colors.textMuted} />
                  </Row>
                ))}
              </Card>
            </View>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
