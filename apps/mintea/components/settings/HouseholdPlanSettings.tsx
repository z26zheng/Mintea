import { useId, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';

import { useConnectBilling } from '../../lib/connectBilling';
import type { ConnectBillingState, ConnectBillingView, ConnectOffer, ConnectTerm } from '../../lib/connectBillingView';
import { PublicResourceLink } from '../PublicResources';
import { Button, Card } from '../ui';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';

const heading = 'text-lg font-semibold tracking-tight text-ink-950 dark:text-ink-50';
const body = 'text-sm leading-5 text-ink-700 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const terms = { monthly: 'Monthly', annual: 'Annual' } as const;
const periods = { monthly: 'month', annual: 'year' } as const;
const sourceNames = { stripe: 'the Mintea billing portal', apple: 'the App Store', google: 'Google Play' } as const;
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const utcDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const amount = (cents: number) => usd.format(cents / 100);

function dateLabel(value: string | undefined) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? utcDate.format(timestamp) : null;
}

function FreePlan() {
  return (
    <Card className="min-w-0 flex-1 gap-3 p-4 sm:p-5" testID="household-plan-free">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={heading}>Mintea Free</Text>
        <View className="flex-row flex-wrap items-baseline gap-x-2">
          <Text className="text-3xl font-semibold tracking-tight text-ink-950 dark:text-white">$0</Text>
          <Text className={body}>per household</Text>
        </View>
        <Text className={body}>Use Free on its own. No trial or payment card.</Text>
      </View>
      <View className="gap-1.5">
        <Text className={body}>Add accounts by hand or import bank statements.</Text>
        <Text className={body}>Organize activity with rules and split transactions.</Text>
        <Text className={body}>Share accounts you choose with your household.</Text>
        <Text className={body}>Export your accounts and activity.</Text>
      </View>
      <View className="-ml-2 flex-row flex-wrap gap-x-1">
        <PublicResourceLink href="/import" label="Import statements" />
        <PublicResourceLink href="/account/new" label="Add manual account" />
      </View>
    </Card>
  );
}

function ConnectBenefits() {
  return (
    <View className="gap-1.5">
      <Text className={body}>Two eligible U.S. bank logins per household, with multiple accounts per login.</Text>
      <Text className={body}>Automatic transaction updates use cached data from Plaid.</Text>
      <Text className={body}>Choose one bank for a current balance check per household each UTC month. No overage fees.</Text>
      <Text className={body}>Connect the two banks you use most and import statements for the rest.</Text>
    </View>
  );
}

function CheckoutOptions({ offer, checkout, busy, opening }: {
  offer: ConnectOffer;
  checkout: (skuId: string) => void;
  busy: boolean;
  opening: boolean;
}) {
  const [term, setTerm] = useState<ConnectTerm>('monthly');
  const renewalId = useId();
  const annualSavings = offer.monthly.amountCents * 12 - offer.annual.amountCents;
  const selectedPrice = amount(offer[term].amountCents);

  return (
    <View className="gap-3">
      <View role="group" accessibilityLabel="Connect billing period" className="flex-row flex-wrap gap-2">
        {(['monthly', 'annual'] as const).map((choice) => {
          const selected = term === choice;
          const price = amount(offer[choice].amountCents);
          const savings = choice === 'annual' && annualSavings > 0 ? `Save ${amount(annualSavings)} a year` : null;
          return (
            <Pressable key={choice} accessibilityRole="button"
              accessibilityLabel={`${terms[choice]}, ${price} per household per ${periods[choice]}${savings ? `, ${savings}` : ''}`}
              accessibilityState={{ selected, disabled: busy }} aria-pressed={selected} disabled={busy}
              onPress={() => { if (!busy) setTerm(choice); }}
              className={`min-h-14 min-w-[128px] flex-1 gap-1 rounded-2xl border px-3 py-2.5 ${focus} ${selected
                ? 'border-mint-600 bg-mint-100 dark:border-mint-400 dark:bg-mint-900'
                : 'border-ink-200 bg-white hover:border-mint-600 dark:border-ink-700 dark:bg-ink-900 dark:hover:border-mint-400'}`}>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{terms[choice]}</Text>
              <Text className={body}><Text className="font-semibold">{price}</Text> / {periods[choice]}</Text>
              {savings ? <Text className="text-sm font-medium text-mint-800 dark:text-mint-200">{savings}</Text> : null}
            </Pressable>
          );
        })}
      </View>
      <Text nativeID={renewalId} className={body}>
        {selectedPrice} per household per {periods[term]}. Renews until canceled.
      </Text>
      <Button label="Continue to checkout" describedBy={renewalId} disabled={busy && !opening} loading={opening}
        onPress={() => { if (!busy) checkout(offer[term].id); }} className="self-start" />
    </View>
  );
}

function paidStatus(state: ConnectBillingState, stale: boolean, billingOwner: boolean) {
  if (state.kind !== 'active' && state.kind !== 'cancelled' && state.kind !== 'grace') return null;
  const term = billingOwner ? terms[state.term] : null;
  if (stale) return { label: 'Last known plan', detail: term };
  if (state.kind === 'grace') {
    const end = dateLabel(state.accessEndsAt);
    return {
      label: billingOwner ? 'Payment needs attention' : 'Grace period',
      detail: [term, end ? `Grace period ends ${end}` : null].filter(Boolean).join(' · '),
    };
  }
  const end = dateLabel(state.periodEndsAt);
  if (state.kind === 'cancelled') {
    const expires = end ? `Access ends ${end}` : 'Access through the current period';
    return { label: 'Renewal canceled', detail: term ? `${term} · ${expires}` : expires };
  }
  return { label: 'Active for your household', detail: term && end ? `${term} · Renews ${end}` : term };
}

function BalanceAllowance({ remaining, resetAt }: { remaining: number; resetAt?: string }) {
  const reset = dateLabel(resetAt);
  return (
    <View className="gap-1 rounded-xl bg-mint-100 p-3 dark:bg-mint-900">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
        {remaining === 1 ? '1 current balance check available' : 'Current balance check used'}
      </Text>
      {reset ? <Text className={body}>Resets {reset} (UTC).</Text> : null}
    </View>
  );
}

export function HouseholdPlanView({ billing }: { billing: ConnectBillingView }) {
  const { state, stale = false, action, feedback, checkout, manage, restore, refresh } = billing;
  const busy = action !== undefined;
  const paid = paidStatus(state, stale, billing.isBillingOwner === true);
  const offer = state.kind === 'available' && checkout && !stale ? state.offer : null;
  const showPlan = Boolean(paid || offer);
  const canManage = Boolean(paid && manage && !stale && billing.isBillingOwner !== false);
  const canRestore = Boolean(restore && !stale && state.kind !== 'off' && state.kind !== 'loading' && billing.isBillingOwner !== false);
  const canRefresh = Boolean(refresh && state.kind !== 'off' && (stale || state.kind === 'pending' || state.kind === 'unavailable'));
  const bundleText = state.kind === 'off' ? 'Connect is not for sale.'
    : stale ? 'Refresh to confirm your current household plan.'
    : state.kind === 'unavailable' ? 'Connect status is temporarily unavailable.'
    : state.kind === 'loading' ? 'Checking your household plan…'
    : state.kind === 'pending' ? 'Connect is awaiting purchase confirmation. This household can keep using Free.'
    : state.kind === 'ended' ? 'Connect access ended. Your household can keep using Free.'
    : state.kind === 'coveredElsewhere' ? 'A Connect purchase is assigned to another household. Contact the purchaser to review it.'
    : state.kind === 'available' && !checkout ? (action === 'checkout' ? 'Opening checkout…' : 'Connect checkout is unavailable here.')
    : null;
  const quota = billing.remainingBalanceChecks;
  const showQuota = paid && !stale && (quota === 0 || quota === 1);
  const billingPrivacy = paid && (billing.isBillingOwner && billing.source
    ? `Manage payment, renewal and cancellation through ${sourceNames[billing.source]}.`
    : 'Connect benefits are shared. The person who purchased Connect manages payments and renewal.');
  return (
    <View className="gap-3">
      <View className={showPlan ? 'flex-row flex-wrap gap-3' : 'gap-3'}>
        <View className={showPlan ? 'min-w-0 grow shrink basis-[268px]' : 'min-w-0'}>
          <FreePlan />
        </View>
        {showPlan ? (
          <View testID="household-plan-connect" className="min-w-0 grow shrink basis-[268px] gap-3 rounded-[22px] border border-mint-200 bg-mint-50 p-4 dark:border-mint-800 dark:bg-mint-950 sm:p-5">
            <View className="gap-1">
              <Text accessibilityRole="header" aria-level={3} className={heading}>Mintea Connect</Text>
              {paid ? <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{paid.label}</Text> : null}
              {paid?.detail ? <Text className={body}>{paid.detail}</Text> : null}
            </View>
            <ConnectBenefits />
            {showQuota ? <BalanceAllowance remaining={quota} resetAt={billing.balanceResetAt} /> : null}
            {offer && checkout ? <CheckoutOptions offer={offer} checkout={checkout} busy={busy} opening={action === 'checkout'} /> : null}
            {billingPrivacy ? <Text className={body}>{billingPrivacy}</Text> : null}
            {canManage ? <Button label="Manage Connect" variant="secondary" disabled={busy && action !== 'manage'} loading={action === 'manage'}
              onPress={() => { if (!busy) manage?.(); }} className="self-start" /> : null}
          </View>
        ) : null}
      </View>
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        {bundleText ? <Text className={body}>{bundleText}</Text> : null}
        {feedback && state.kind !== 'off' ? <Text className={feedback.kind === 'error' ? 'text-sm leading-5 text-negative' : body}>{feedback.message}</Text> : null}
      </View>
      {canRestore || canRefresh ? (
        <View className="flex-row flex-wrap gap-2">
          {canRefresh ? <Button label="Check plan status" variant="secondary" disabled={busy && action !== 'refresh'} loading={action === 'refresh'}
            onPress={() => { if (!busy) refresh?.(); }} /> : null}
          {canRestore ? <Button label="Restore purchase" variant="ghost" disabled={busy && action !== 'restore'} loading={action === 'restore'}
            onPress={() => { if (!busy) restore?.(); }} /> : null}
        </View>
      ) : null}
      <Text className={body}>SimpleFIN Bridge has its own subscription, billed separately by SimpleFIN.</Text>
    </View>
  );
}

function OpenHouseholdPlan() {
  const billing = useConnectBilling();
  return <HouseholdPlanView billing={billing} />;
}

export function HouseholdPlanSettings({ topic, targetRef, onTopic, busy }: SettingsPanelProps & { busy: boolean }) {
  const focused = useIsFocused();
  const expanded = topic === 'household-plan';
  const { label, detail, icon } = settingsTopics['household-plan'];
  return (
    <Card className="overflow-hidden">
      <SettingsDisclosure targetRef={expanded ? targetRef : undefined} label={label} detail={detail} icon={icon}
        expanded={expanded} disabled={busy} onToggle={() => onTopic(expanded ? null : 'household-plan')}>
        {expanded && focused ? <OpenHouseholdPlan /> : null}
      </SettingsDisclosure>
    </Card>
  );
}
