import { Fragment, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Platform, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { DisconnectBank } from './DisconnectBank';
import { PlaidActivityReviews } from './PlaidActivityReviews';
import { onlineManager, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  assessConnection, formatFullDate, formatPlaidPhoneNumber, normalizePlaidPhoneNumber,
  plaidItemsQuery, profileQuery, queryKeys, disconnectPlaidItem, fetchPlaidDisconnectProgress, type PlaidDisconnectMode,
  tryToIsoDateInTimeZone, updatePlaidItemPhone, type BankConnection,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { bankConnectionLabels } from '../../lib/bankConnectionLabels';
import { bankConnectionIntent } from '../../lib/bankConnectionNavigation';
import { Button, Card, Divider, ErrorNotice, Field, Skeleton } from '../ui';
import { PlaidConnectOptions, PlaidConnectionFeedback } from '../PlaidConnectOptions';
import { LinkAccountButton } from '../PlaidLink';
import { ConnectionDetail } from '../ConnectionHealth';
import { RefreshFeedback, useAccountRefresh } from '../AccountRefresh';
import { SettingsDisclosure, SettingsHeading, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';
import { sameSettingsConnection, type BankPhoneDraft, type SettingsDrafts } from './settingsDrafts';
import { settingsBankDisconnectKey } from './settingsMutations';

const offlineDisconnect = new Error('Connect to the internet before disconnecting your bank.');

function Bank({ item, label, timeZone, onDisconnected, expanded, onToggle, busy, pendingMode, phoneDraft, onPhoneDraft, targetRef, refreshing }: {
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
}) {
  const { client, session } = useAuth();
  const queries = useQueryClient();
  const [action, setAction] = useState<'phone' | 'disconnect' | null>(null);
  const health = assessConnection(item, new Date());
  const owner = session?.user.id === item.owner_user_id;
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
    mutationFn: async (type: PlaidDisconnectMode) => {
      if (!owner) throw new Error('Only the connection owner can make this change.');
      if (!onlineManager.isOnline()) throw offlineDisconnect;
      return disconnectPlaidItem(client, item.id, type);
    },
    onSuccess: (result) => {
      if (result) {
        const bank = item.institution_name || 'Bank';
        const count = result.accountsKept + result.accountsRemoved;
        onDisconnected(`${bank} disconnected. ${count} ${count === 1 ? 'account' : 'accounts'} ${result.mode === 'keep' ? 'kept for manual updates' : 'archived'}.`);
      }
      setAction(null);
      onPhoneDraft();
      // The disconnect is complete. Refresh the workspace without holding the session open.
      void queries.invalidateQueries();
    },
    onError: (error) => {
      if (error !== offlineDisconnect) void queries.invalidateQueries({ queryKey: ['plaid-disconnect-progress'] });
    },
  });
  const close = () => { mutation.reset(); phoneEdit.reset(); setAction(null); };
  const disconnectBusy = mutation.isPending || refreshing;
  const date = item.last_balance_refreshed_at && new Date(item.last_balance_refreshed_at);
  const refreshedOn = date && timeZone ? tryToIsoDateInTimeZone(date, timeZone) : null;

  return (
    <SettingsDisclosure targetRef={targetRef} label={label} icon="business-outline"
      detail={pendingMode ? 'Disconnect pending' : draft ? `${health.label} · Unsaved phone draft` : health.label}
      expanded={expanded} disabled={busy} onToggle={() => { close(); onToggle(); }}>
      <View className="gap-1">
        {pendingMode ? (
          <Text className="text-sm text-ink-600 dark:text-ink-400">
            Bank updates are paused until the disconnection finishes.
          </Text>
        ) : <ConnectionDetail health={health} />}
        <Text className="text-sm text-ink-600 dark:text-ink-400">
          {refreshedOn ? `Balance refreshed ${formatFullDate(refreshedOn)}`
            : date ? 'Balance refresh date unavailable.' : 'No real-time balance refresh yet.'}
        </Text>
      </View>
      {!owner ? <Text className="text-sm text-ink-500 dark:text-ink-400">Managed by the family member who connected this bank.</Text>
        : pendingMode ? (
          <View className="gap-2">
            <Text className="text-sm text-ink-600 dark:text-ink-400">
              {pendingMode === 'keep' ? 'Your accounts will be kept for manual updates.' : 'Your accounts will be archived.'}
            </Text>
            {draft ? (
              <Button label="Discard phone draft" variant="ghost" disabled={busy}
                onPress={() => { onPhoneDraft(); close(); }} />
            ) : null}
            <Button label="Finish disconnection" loading={mutation.isPending} disabled={disconnectBusy} onPress={() => mutation.mutate(pendingMode)} />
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
          <DisconnectBank connectionLabel={label} headingLevel={4} busy={disconnectBusy} submitting={mutation.isPending} onCancel={close}
            onConfirm={(mode) => mutation.mutate(mode)} />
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
            <View className="flex-row flex-wrap items-center justify-end gap-2">
              {health.action === 'reconnect' ? (
                <LinkAccountButton label="Reconnect" itemId={item.id} onLinked={() => queries.invalidateQueries()} />
              ) : null}
              <Button label="Disconnect" variant="secondary" disabled={disconnectBusy} onPress={() => setAction('disconnect')} />
            </View>
          </View>
        )}
      {mutation.isError ? <ErrorNotice message={mutation.error.message} /> : null}
    </SettingsDisclosure>
  );
}

export function BankSettings({ topic, onTopic, targetRef, phoneDrafts, onPhoneDraft }: SettingsPanelProps & {
  phoneDrafts: SettingsDrafts['bankPhones'];
  onPhoneDraft: (id: string, draft?: BankPhoneDraft, expected?: BankPhoneDraft) => void;
}) {
  const { client, session } = useAuth();
  const focused = useIsFocused();
  const connectionsHeading = useRef<Text>(null);
  const items = useQuery(plaidItemsQuery(client));
  const progress = useQuery({
    queryKey: ['plaid-disconnect-progress', session?.user.id],
    queryFn: () => fetchPlaidDisconnectProgress(client),
    enabled: Boolean(session),
    refetchOnMount: 'always',
  });
  const pendingModes = new Map(progress.data?.map(({ item_id, mode }) => [item_id, mode]));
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

  const canSync = !!visibleItems?.some((item) => item.owner_user_id === userId && !pendingModes.has(item.id));
  const refresh = useAccountRefresh(canSync);
  return (
    <View className="gap-3">
      <PlaidConnectionFeedback />
      <PlaidActivityReviews fallback={() => connectionsHeading.current} />
      {confirmation ? <Text accessibilityLiveRegion="polite" aria-live="polite"
        className="text-sm font-medium text-mint-800 dark:text-mint-300">{confirmation}</Text> : null}
      <RefreshFeedback state={refresh} />
      {items.isSuccess && householdId ? (
        <Card className="overflow-hidden">
          <SettingsDisclosure targetRef={topic === 'connect' ? targetRef : undefined} label={settingsTopics.connect.label} icon={settingsTopics.connect.icon}
            detail="Sync activity and balances through Plaid." expanded={topic === 'connect'} disabled={busy}
            onToggle={() => onTopic(topic === 'connect' ? null : 'connect')}>
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
              You can keep tracking accounts manually. You choose which accounts to share.
            </Text>
            <PlaidConnectOptions primaryLabel="Connect a bank" />
          </SettingsDisclosure>
        </Card>
      ) : null}
      <View ref={topic === 'connections' && !bankTarget && !waitingForBankTarget ? targetRef : undefined} tabIndex={-1}
        className="min-h-11 flex-row flex-wrap items-center justify-between gap-2">
        <SettingsHeading ref={connectionsHeading}>Connections</SettingsHeading>
        {canSync ? <Button label={refresh.refreshing ? 'Refreshing banks…' : 'Refresh banks'} variant="ghost"
          onPress={refresh.refresh} disabled={busy || refresh.refreshing} /> : null}
      </View>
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
              <Fragment key={item.id}>
                {index ? <Divider /> : null}
                <Bank item={item} label={connectionLabels.get(item.id) ?? 'Bank connection'}
                  pendingMode={pendingModes.get(item.id)} expanded={displayedBank === item.id && topic !== 'connect'} busy={busy}
                  refreshing={items.isFetching || progress.isFetching}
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
    </View>
  );
}
