import { useEffect, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  disablePropertyAutoValuation,
  equityGain,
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
import { Badge, Button, Card, Field, IconBadge, Money } from './ui';

type ValueAction = { type: 'manual'; cents: number; version: string } | { type: 'estimate'; monthly: boolean } | { type: 'disable' };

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
  const [showConsent, setShowConsent] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const change = useMutation({
    networkMode: 'always',
    mutationFn: async (action: ValueAction) => {
      const scope = { accountId: account.id, householdId: account.household_id };
      if (action.type === 'manual') {
        await setPropertyValue(client, { ...scope, valueCents: action.cents, expectedUpdatedAt: action.version });
      } else if (action.type === 'estimate') {
        await refreshPropertyValue(client, account.id, action.monthly);
      } else {
        await disablePropertyAutoValuation(client, scope);
      }
    },
    onSuccess: async (_result, action) => {
      setEdit(null);
      setShowConsent(false);
      setStatus(action.type === 'disable' ? 'Monthly RentCast estimates turned off.' : 'Property value saved.');
      await queryClient.invalidateQueries();
    },
    onSettled: () => { changing.current = false; },
  });

  const editing = edit !== null || showConsent;
  const parsed = edit ? parseManualAccountAmount(normalizeOpeningBalance(edit.amount, Platform.OS)) : null;
  const dirty = Boolean(edit && edit.amount !== edit.original && (parsed === null || parsed !== parseManualAccountAmount(edit.original)));
  useEffect(() => {
    onState({ editing, dirty, busy: change.isPending });
  }, [change.isPending, dirty, editing, onState]);

  function submit(action: ValueAction) {
    if (!isOwner || disabled || changing.current) return;
    changing.current = true;
    setFormError(null);
    setStatus(null);
    change.mutate(action);
  }

  const details = property.data;
  const isOwner = account.owner_user_id === session?.user.id;
  if (property.isPending) return <Card className="mb-5 p-4"><Text className="text-sm text-ink-600 dark:text-ink-400">Loading property details…</Text></Card>;
  if (property.isError) return (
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
  const canEstimate = isOwner && account.currency === 'USD' && Boolean(details.address_line.trim());
  const busy = disabled || change.isPending;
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
            {monthly ? <Badge label="Monthly estimates on" tone="accent" /> : null}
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
        {details.valuation_error && monthly ? <Text className="text-sm text-amber-800 dark:text-amber-200">{details.valuation_error}</Text> : null}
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
      ) : showConsent ? (
        <View className="gap-3 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
          <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
            RentCast receives this address and any saved property measurements. A successful estimate becomes the current value.
          </Text>
          <Button label={monthly ? 'Send address once and stop monthly estimates' : 'Send address for one estimate'}
            variant="secondary" disabled={busy}
            onPress={() => submit({ type: 'estimate', monthly: false })} />
          <Button label={monthly ? 'Send address and keep monthly estimates' : 'Send address and allow monthly estimates'}
            variant="secondary" disabled={busy}
            onPress={() => submit({ type: 'estimate', monthly: true })} />
          <Button label="Cancel RentCast request" variant="ghost" disabled={busy} onPress={() => { setShowConsent(false); change.reset(); }} />
        </View>
      ) : isOwner ? (
        <View className="gap-2">
          {canSetValue ? <Button label="Set value manually" variant="secondary" disabled={busy} onPress={() => {
            setFormError(null);
            setStatus(null);
            change.reset();
            const current = details.last_valuation_cents ?? account.current_balance_cents;
            const amount = Number.isSafeInteger(current) ? manualAccountAmountInput(current, true) : '';
            setEdit({ amount, original: amount, version: details.updated_at });
          }} /> : null}
          {canEstimate ? <Button label="Get a RentCast estimate" variant="secondary" disabled={busy}
            onPress={() => { setShowConsent(true); setStatus(null); change.reset(); }} /> : null}
          {monthly ? <Button label="Turn off monthly estimates" variant="ghost" disabled={disabled} loading={change.isPending} onPress={() => submit({ type: 'disable' })} /> : null}
        </View>
      ) : null}

      {change.isPending && showConsent ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-400">Getting a RentCast estimate…</Text> : null}
      {change.error ? (
        <View className="gap-2">
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-sm text-red-700 dark:text-red-300">{change.error.message}</Text>
          {change.error.message.includes('changed while') || change.error.message.includes('changed before') ? (
            <Button label="Reload property" variant="secondary" disabled={busy} onPress={() => confirmReset(() => {
              setEdit(null);
              setShowConsent(false);
              change.reset();
              void queryClient.invalidateQueries();
            })} />
          ) : null}
        </View>
      ) : null}
      {status ? <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-300">{status}</Text> : null}
    </Card>
  );
}
