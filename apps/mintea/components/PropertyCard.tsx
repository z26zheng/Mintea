import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  disablePropertyAutoValuation,
  EdgeFunctionResponseError,
  equityGain,
  externalPropertyLookupsOpen,
  formatFullDate,
  formatMoney,
  isManualAccountCurrency,
  manualAccountAmountInput,
  parseManualAccountAmount,
  profileQuery,
  propertyAddress,
  propertyQuery,
  refreshPropertyValue,
  setPropertyValue,
  tryToIsoDateInTimeZone,
  valuationRange,
  type AccountRow,
} from '@mintea/core';

import { normalizeOpeningBalance } from '../lib/manualAccountEntry';
import { useAuth } from '../lib/auth';
import { withRequestDeadline } from '../lib/requestDeadline';
import { Badge, Button, Card, Field, IconBadge, Money } from './ui';

type ValueAction = { type: 'manual'; cents: number; version: string } |
  { type: 'estimate'; monthly: boolean; version: string } | { type: 'disable' };

export function PropertyCard({ account, disabled, onState, confirmReset }: {
  account: AccountRow;
  disabled: boolean;
  onState: (state: { editing: boolean; dirty: boolean; busy: boolean }) => void;
  confirmReset: (action: () => void) => void;
}) {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const property = useQuery(propertyQuery(client, account.id));
  const profile = useQuery(profileQuery(client));
  const changing = useRef(false);
  const [edit, setEdit] = useState<{ amount: string; original: string; version: string } | null>(null);
  const [consent, setConsent] = useState<{ id: string; version: string } | null>(null);
  const showConsent = externalPropertyLookupsOpen && consent?.id === account.id;
  const [estimateRecovery, setEstimateRecovery] = useState<{ id: string; message: string } | null>(null);
  const recovery = estimateRecovery?.id === account.id ? estimateRecovery : null;
  const [reloading, setReloading] = useState(false);
  const reloadInProgress = useRef(false);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const change = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async (action: ValueAction) => {
      const scope = { accountId: account.id, householdId: account.household_id };
      if (action.type === 'manual') {
        await setPropertyValue(client, { ...scope, valueCents: action.cents, expectedUpdatedAt: action.version });
      } else if (action.type === 'estimate') {
        const unclear = 'Could not confirm this estimate. Reload the property before requesting another one.';
        const result = await withRequestDeadline((signal) => refreshPropertyValue(client, {
          accountId: account.id, expectedRevision: action.version, monthly: action.monthly,
        }, signal), unclear);
        if (result.refreshed !== 1 || result.failed || result.deferred) throw new Error(unclear);
      } else {
        await disablePropertyAutoValuation(client, scope);
      }
    },
    onSuccess: async (_result, action) => {
      setEdit(null);
      setConsent(null);
      if (action.type !== 'disable') setEstimateRecovery(null);
      setReloadError(null);
      setStatus(action.type === 'disable' ? 'Monthly RentCast estimates turned off.' : 'Property value saved.');
      await withRequestDeadline(() => queryClient.invalidateQueries(), 'Could not refresh Accounts.', 5_000).catch(() => {});
    },
    onError: (error, action) => {
      if (action.type !== 'estimate') return;
      const declined = error instanceof EdgeFunctionResponseError && ['paused', 'limited', 'unavailable'].includes(error.code);
      if (!declined) setEstimateRecovery({ id: account.id, message: error.message });
    },
    onSettled: () => { changing.current = false; },
  });

  const editing = edit !== null || showConsent;
  const parsed = edit ? parseManualAccountAmount(normalizeOpeningBalance(edit.amount)) : null;
  const dirty = Boolean(edit && edit.amount !== edit.original && (parsed === null || parsed !== parseManualAccountAmount(edit.original)));
  useEffect(() => {
    onState({ editing, dirty, busy: change.isPending });
  }, [change.isPending, dirty, editing, onState]);

  function submit(action: ValueAction) {
    if (!isOwner || disabled || changing.current || reloadInProgress.current) return;
    if (action.type === 'estimate' && (!showConsent || !canEstimate || estimateBlocked || (action.monthly && !monthly) ||
        action.version !== details?.updated_at)) return;
    changing.current = true;
    setFormError(null);
    setStatus(null);
    change.mutate(action);
  }

  const details = property.data;
  const isOwner = account.owner_user_id === session?.user.id;
  if (property.isPending) return <Card className="mb-5 p-4"><Text className="text-sm text-ink-600 dark:text-ink-400">Loading property details…</Text></Card>;
  if (property.isError && !details) return (
    <Card className="mb-5 gap-3 p-4">
      <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">Could not load property details.</Text>
      <Button label="Try again" variant="secondary" onPress={() => void property.refetch()} />
    </Card>
  );
  if (!details) return null;

  const range = valuationRange(details);
  const gain = equityGain(details, account.current_balance_cents);
  const rentcast = details.valuation_source === 'rentcast';
  const monthly = Boolean(details.rentcast_consent_at);
  const canSetValue = isOwner && isManualAccountCurrency(account.currency);
  const canEstimate = externalPropertyLookupsOpen && isOwner && account.currency === 'USD' && Boolean(details.address_line.trim());
  const busy = disabled || change.isPending || reloading;
  const estimateChanged = showConsent && consent.version !== details.updated_at;
  const estimateBlocked = recovery !== null || estimateChanged || change.isError;
  const changeError = change.error?.message ?? recovery?.message;

  async function reloadProperty() {
    if (reloadInProgress.current || changing.current) return;
    reloadInProgress.current = true;
    setReloading(true);
    setReloadError(null);
    try {
      const latest = await withRequestDeadline(() => property.refetch({ throwOnError: true }), 'Could not reload the property.', 5_000);
      if (!latest.data) throw new Error('The property is unavailable.');
      setEdit(null);
      setConsent(null);
      setEstimateRecovery(null);
      change.reset();
      void queryClient.invalidateQueries();
    } catch {
      setReloadError('Could not reload the property. Try again.');
    } finally {
      reloadInProgress.current = false;
      setReloading(false);
    }
  }

  function editValue() {
    if (!details || !canSetValue || busy || changing.current) return;
    setFormError(null);
    setStatus(null);
    setConsent(null);
    change.reset();
    const current = details.last_valuation_cents ?? account.current_balance_cents;
    const amount = Number.isSafeInteger(current) ? manualAccountAmountInput(current, true) : '';
    setEdit({ amount, original: amount, version: details.updated_at });
  }
  const valuedOn = details.last_valued_at && profile.data
    ? tryToIsoDateInTimeZone(new Date(details.last_valued_at), profile.data.timezone)
    : null;
  const attributes = [
    details.property_type,
    details.bedrooms !== null ? details.bedrooms + ' bd' : null,
    details.bathrooms !== null ? details.bathrooms + ' ba' : null,
    details.square_footage ? details.square_footage.toLocaleString() + ' sq ft' : null,
  ].filter(Boolean).join(' · ');

  return (
    <Card className="mb-5 gap-4 p-4">
      <View className="flex-row items-start gap-3">
        <IconBadge name="home-outline" size={42} />
        <View className="min-w-0 flex-1 gap-1">
          <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">{propertyAddress(details) || account.name}</Text>
          {attributes ? <Text className="text-sm text-ink-600 dark:text-ink-400">{attributes}</Text> : null}
          <View className="flex-row flex-wrap gap-2">
            <Badge label={rentcast ? 'RentCast estimate' : 'Manual value'} tone={rentcast ? 'accent' : 'neutral'} />
            {monthly ? <Badge label={externalPropertyLookupsOpen ? 'Monthly estimates on' : 'Monthly estimates paused'}
              tone={externalPropertyLookupsOpen ? 'accent' : 'neutral'} /> : null}
          </View>
        </View>
      </View>

      <View className="gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
        <Money cents={account.current_balance_cents} currency={account.currency} size="xl" />
        {range ? <Text className="text-sm text-ink-600 dark:text-ink-400">Estimated range {formatMoney(range.lowCents, { currency: account.currency })} to {formatMoney(range.highCents, { currency: account.currency })}</Text> : null}
        {details.last_valued_at && profile.data ? <Text className="text-sm text-ink-600 dark:text-ink-400">
          {valuedOn ? `Valued ${formatFullDate(valuedOn)}` : 'Valuation date unavailable'}
        </Text> : null}
        {gain ? (
          <Text className="text-sm text-ink-600 dark:text-ink-400">
            {formatMoney(gain.changeCents, { currency: account.currency, signDisplay: 'exceptZero' })}
            {' (' + (gain.changeRatio * 100).toFixed(1) + '%) since purchase'}
            {details.purchase_date ? ' on ' + formatFullDate(details.purchase_date) : ''}
          </Text>
        ) : null}
        {details.valuation_error && monthly && externalPropertyLookupsOpen ? <Text className="text-sm text-amber-800 dark:text-amber-200">{details.valuation_error}</Text> : null}
      </View>

      {edit ? (
        <View className="gap-3 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
          <Field autoFocus label={'Property value (' + account.currency + ')'} value={edit.amount}
            onChangeText={(amount) => { setFormError(null); setEdit({ ...edit, amount }); }}
            editable={!busy} inputMode="decimal" keyboardType="decimal-pad" maxLength={24} error={formError ?? undefined} />
          {monthly ? <Text className="text-sm text-ink-600 dark:text-ink-400">Saving a manual value turns off monthly RentCast estimates.</Text> : null}
          <Button label="Save manual value" disabled={disabled} loading={change.isPending} onPress={() => {
            const cents = parsed;
            if (cents === null || cents < 0) {
              setFormError('Enter a non-negative amount with up to two decimal places.');
              return;
            }
            submit({ type: 'manual', cents, version: edit.version });
          }} />
          <Button label="Cancel value edit" variant="ghost" disabled={busy}
            onPress={() => confirmReset(() => { setEdit(null); change.reset(); })} />
        </View>
      ) : showConsent && isOwner ? (
        <View className="gap-3 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
          <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
            RentCast receives this address and any saved property type and measurements. A successful estimate becomes the current value.
            {!monthly ? ' You can request one estimate at a time. Monthly estimates are currently unavailable.' : null}
          </Text>
          {estimateChanged ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">
            The property changed. Close this request and review the current details.
          </Text> : null}
          <Button label={monthly ? 'Send address once and stop monthly estimates' : 'Send address for one estimate'}
            variant="secondary" disabled={busy || !canEstimate || estimateBlocked}
            onPress={() => submit({ type: 'estimate', monthly: false, version: consent.version })} />
          {monthly ? <Button label="Send address and keep monthly estimates"
            variant="secondary" disabled={busy || !canEstimate || estimateBlocked}
            onPress={() => submit({ type: 'estimate', monthly: true, version: consent.version })} /> : null}
          {canSetValue && change.isError ? <Button label="Set value manually" variant="secondary" disabled={busy} onPress={editValue} /> : null}
          <Button label="Cancel RentCast request" variant="ghost" disabled={busy} onPress={() => { setConsent(null); change.reset(); }} />
        </View>
      ) : isOwner ? (
        <View className="gap-2">
          {canSetValue ? <Button label="Set value manually" variant="secondary" disabled={busy} onPress={editValue} /> : null}
          {!externalPropertyLookupsOpen && !monthly ? <Text className="text-sm text-ink-600 dark:text-ink-400">
            Property estimates are paused.
          </Text> : null}
          {canEstimate ? <Button label="Get a RentCast estimate" variant="secondary" disabled={busy || recovery !== null}
            onPress={() => { setConsent({ id: account.id, version: details.updated_at }); setStatus(null); change.reset(); }} /> : null}
          {monthly ? <Button label="Turn off monthly estimates" variant="ghost" disabled={disabled} loading={change.isPending} onPress={() => submit({ type: 'disable' })} /> : null}
        </View>
      ) : null}

      {change.isPending && showConsent ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-400">Getting a RentCast estimate…</Text> : null}
      {changeError || reloadError || estimateChanged ? (
        <View className="gap-2">
          {changeError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-sm text-red-700 dark:text-red-300">{changeError}</Text> : null}
          {reloadError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-sm text-red-700 dark:text-red-300">{reloadError}</Text> : null}
          {recovery || reloadError || estimateChanged || changeError?.includes('changed while') || changeError?.includes('changed before') ? (
            <Button label="Reload property" variant="secondary" disabled={disabled || change.isPending} loading={reloading}
              onPress={() => confirmReset(() => void reloadProperty())} />
          ) : null}
        </View>
      ) : null}
      {status ? <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-300">{status}</Text> : null}
    </Card>
  );
}
