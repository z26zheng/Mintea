import { useId, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';

import { useConnectBilling } from '../../lib/connectBilling';
import type { ConnectBillingState, ConnectBillingView, ConnectOffer, ConnectTerm } from '../../lib/connectBillingView';
import { PublicResourceLink, PublicSupportContact } from '../PublicResources';
import { Button, Card } from '../ui';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';

const heading = 'text-lg font-semibold tracking-tight text-ink-950 dark:text-ink-50';
const body = 'text-sm leading-5 text-ink-700 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const terms = { monthly: 'Monthly', annual: 'Annual' } as const;
const periods = { monthly: 'month', annual: 'year' } as const;
const sourceNames = { stripe: 'the Mintea billing portal', apple: 'the App Store', google: 'Google Play' } as const;
const sourcePlatforms = { stripe: 'web', apple: 'ios', google: 'android' } as const;
const billingDevices = { stripe: 'Mintea on the web', apple: 'Mintea on an iPhone or iPad', google: 'Mintea on Android' } as const;
const pendingPurchaseChecks = {
  stripe: 'Check the status of your original Stripe checkout.',
  apple: 'Check your App Store purchase history.',
  google: 'Check your Google Play order history.',
} as const;
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const utcDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const amount = (cents: number) => usd.format(cents / 100);
const afterPaidAccess = 'When paid access ends, Connect’s automatic bank updates stop. Your saved history, manual tracking, imports and exports stay available on Free.';

function dateLabel(value: string | undefined) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? utcDate.format(timestamp) : null;
}

function FreePlan({ current }: { current: boolean }) {
  return (
    <Card className="min-w-0 flex-1 gap-3 p-4 sm:p-5" testID="household-plan-free">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={heading}>Mintea Free</Text>
        <View className="flex-row flex-wrap items-baseline gap-x-2">
          <Text className="text-3xl font-semibold tracking-tight text-ink-950 dark:text-white">$0</Text>
          <Text className={body}>per household</Text>
        </View>
        <Text className={body}>{current ? 'No trial or payment card required.' : 'Free tools are included with every household plan.'}</Text>
        {current ? <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">Current household plan</Text> : null}
      </View>
      <View className="gap-1.5">
        <Text className={body}>Add accounts by hand or import bank statements.</Text>
        <Text className={body}>Organize activity with rules and split transactions.</Text>
        <Text className={body}>Set budgets, track goals and review spending together.</Text>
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

function PlanResources() {
  return (
    <View className="-ml-2 flex-row flex-wrap gap-x-1">
      <PublicResourceLink href="/privacy" label="Privacy policy" />
      <PublicResourceLink href="/terms" label="Terms of service" />
      <PublicResourceLink href={{ pathname: '/help', params: { topic: 'pricing' } }} label="Pricing help" />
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
  const renewal = `${selectedPrice} USD per household per ${periods[term]}, plus applicable taxes. Renews automatically until canceled.`;

  return (
    <View className="gap-3">
      <View role="group" accessibilityLabel="Connect billing period" className="flex-row flex-wrap gap-2">
        {(['monthly', 'annual'] as const).map((choice) => {
          const selected = term === choice;
          const price = amount(offer[choice].amountCents);
          const savings = choice === 'annual' && annualSavings > 0 ? `Save ${amount(annualSavings)} a year` : null;
          return (
            <Pressable key={choice} accessibilityRole="button"
              accessibilityLabel={`${terms[choice]}, ${price} USD per household per ${periods[choice]}${savings ? `, ${savings}` : ''}`}
              accessibilityState={{ selected, disabled: busy }} aria-pressed={selected} disabled={busy}
              onPress={() => { if (!busy) setTerm(choice); }}
              className={`min-h-14 min-w-[128px] flex-1 gap-1 rounded-2xl border px-3 py-2.5 ${focus} ${selected
                ? 'border-mint-600 bg-mint-100 dark:border-mint-400 dark:bg-mint-900'
                : 'border-ink-200 bg-white hover:border-mint-600 dark:border-ink-700 dark:bg-ink-900 dark:hover:border-mint-400'}`}>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{terms[choice]}</Text>
              <Text className={body}><Text className="font-semibold">{price}</Text> / {periods[choice]}</Text>
              {savings ? <>
                <Text className={body}>About {amount(Math.round(offer.annual.amountCents / 12))} / month</Text>
                <Text className="text-sm font-medium text-mint-800 dark:text-mint-200">{savings} vs. monthly</Text>
              </> : null}
            </Pressable>
          );
        })}
      </View>
      <Text nativeID={renewalId} className={body}>{renewal}</Text>
      <View className="gap-1.5">
        <Text className={body}>Disconnecting a bank won’t free up that login until the provider’s next billing period.</Text>
        <Text className={body}>Each UTC month allows up to two attempts to deliver one current balance check. If both attempts fail, checks are temporarily unavailable until the next UTC month.</Text>
        <Text className={body}>{afterPaidAccess}</Text>
      </View>
      <PlanResources />
      <Button label="Continue to checkout" describedBy={renewalId}
        accessibilityHint={Platform.OS === 'web' ? undefined : renewal} disabled={busy && !opening} loading={opening}
        onPress={() => { if (!busy) checkout(offer[term].id); }} className="self-start" />
    </View>
  );
}

function paidStatus(state: ConnectBillingState, stale: boolean, billingOwner: boolean, source: ConnectBillingView['source']) {
  if (state.kind !== 'active' && state.kind !== 'cancelled' && state.kind !== 'grace') return null;
  const term = billingOwner && state.term ? terms[state.term] : null;
  if (stale) return { label: 'Last known plan', detail: term };
  if (state.kind === 'grace') {
    const end = dateLabel(state.accessEndsAt);
    return {
      label: billingOwner ? 'Payment needs attention' : 'Grace period',
      detail: [term, end ? `Grace period ends ${end} (UTC)` : null].filter(Boolean).join(' · '),
    };
  }
  const end = dateLabel(state.periodEndsAt);
  if (state.kind === 'cancelled') {
    const confirmedCancellation = billingOwner && source === 'stripe';
    const label = confirmedCancellation ? 'Renewal canceled' : billingOwner ? 'Check renewal status' : 'Current paid period';
    const coverage = end
      ? `${confirmedCancellation ? 'Access ends' : 'Paid through'} ${end} (UTC)`
      : 'Access through the current period';
    return { label, detail: term ? `${term} · ${coverage}` : coverage };
  }
  return { label: 'Active for your household', detail: term && end ? `${term} · Paid through ${end} (UTC)` : term };
}

function BalanceAllowance({ remaining, resetAt, status }: {
  remaining?: number; resetAt?: string; status?: ConnectBillingView['balanceStatus'];
}) {
  const reset = dateLabel(resetAt);
  const label = status === 'in_progress' ? 'Current balance check in progress'
    : status === 'unavailable' ? 'Current balance check temporarily unavailable'
    : remaining === 1 ? '1 unused current balance check' : 'Current balance check used this month';
  return (
    <View className="gap-1 rounded-xl bg-mint-100 p-3 dark:bg-mint-900">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
        {label}
      </Text>
      {reset ? <Text className={body}>Resets {reset} (UTC).</Text> : null}
      {status === undefined && remaining === 1 ? <>
        <Text className={body}>Choose an eligible bank you’ve linked. You’ll confirm before using the check.</Text>
        <PublicResourceLink href={{ pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } }} label="Review bank connections" />
      </> : null}
    </View>
  );
}

export function HouseholdPlanView({ billing }: { billing: ConnectBillingView }) {
  const { state, stale = false, action, feedback, source, checkout, manage, resume, restore, refresh } = billing;
  const busy = action !== undefined;
  const purchaser = billing.isBillingOwner === true;
  const matchesPlatform = source !== undefined && sourcePlatforms[source] === Platform.OS;
  const paid = paidStatus(state, stale, purchaser, source);
  const offer = state.kind === 'available' && checkout && !stale && matchesPlatform ? state.offer : null;
  const showPlan = Boolean(paid || offer);
  const currentFree = !stale && (state.kind === 'off' || state.kind === 'free' || state.kind === 'available' || state.kind === 'pending' ||
    state.kind === 'ended' || state.kind === 'coveredElsewhere');
  const canManage = Boolean((paid || state.kind === 'ended') && manage && !stale && purchaser && matchesPlatform);
  const canResume = Boolean(state.kind === 'pending' && resume && !stale && purchaser && source === 'stripe' && matchesPlatform);
  const canRestore = Boolean(restore && !stale && matchesPlatform && state.kind !== 'off' && state.kind !== 'loading' && billing.isBillingOwner !== false);
  const canRefresh = Boolean(refresh && state.kind !== 'off' && (stale || state.kind === 'pending' || state.kind === 'unavailable' ||
    ((paid || state.kind === 'ended') && purchaser && matchesPlatform)));
  const statusMessage = state.kind === 'off' ? 'New Connect subscriptions are paused.'
    : state.kind === 'free' ? 'Already purchased Connect for this household? Restore it with the original store account.'
    : stale ? 'Refresh to confirm your current household plan.'
    : state.kind === 'unavailable' ? 'Connect status is temporarily unavailable.'
    : state.kind === 'loading' ? 'Checking your household plan…'
    : state.kind === 'pending' ? 'Connect is awaiting purchase confirmation. This household can keep using Free.'
    : state.kind === 'ended' ? 'Connect access ended. Banks linked through Connect stopped updating automatically. Your saved history is still available on Free.'
    : state.kind === 'coveredElsewhere' ? 'A Connect purchase is assigned to another household. Contact the purchaser to review it.'
    : state.kind === 'available' && !offer ? (action === 'checkout' ? 'Opening checkout…' : 'Connect checkout is unavailable here.')
    : null;
  const quota = billing.remainingBalanceChecks;
  const showQuota = paid && !stale && (quota === 0 || quota === 1 || billing.balanceStatus !== undefined);
  const renewalCents = billing.renewalAmountCents;
  const showRenewal = state.kind === 'active' && purchaser && source === 'stripe' && !stale && renewalCents !== undefined &&
    Number.isSafeInteger(renewalCents) && renewalCents > 0;
  const missingManagement = paid && purchaser && !stale && matchesPlatform && !canManage;
  const billingPrivacy = paid && !stale && (purchaser && source
    ? (missingManagement ? (source === 'stripe'
      ? 'The billing portal is temporarily unavailable. Contact Mintea support for help with renewal or cancellation.'
      : `You can check renewal or cancel in your subscriptions in ${sourceNames[source]}.`)
      : matchesPlatform ? `Manage payment, renewal and cancellation through ${sourceNames[source]}.`
      : `To manage payments, renewal and cancellation, open ${billingDevices[source]}.`)
    : 'Connect benefits are shared. The person who purchased Connect manages payments and renewal.');
  const free = (
    <View className={showPlan ? 'min-w-0 grow shrink basis-[268px]' : 'min-w-0'}>
      <FreePlan current={currentFree} />
    </View>
  );
  const statusActions = (
    <>
      {statusMessage || feedback ? <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        {statusMessage ? <Text className={body}>{statusMessage}</Text> : null}
        {state.kind === 'pending' && !stale ? <Text className={body}>{canResume
          ? 'Resume your checkout if you haven’t paid. After you return, check plan status.'
          : 'If you already paid, check plan status before trying another purchase.'}</Text> : null}
        {state.kind === 'pending' && purchaser && !stale ? <Text className={body}>
          {source ? pendingPurchaseChecks[source] : 'Check with your original billing provider.'}{' '}
          If you’re still unsure about the payment, contact Mintea support. Keep any receipt you received.
        </Text> : null}
        {state.kind === 'ended' && canManage ? <Text className={body}>
          Check your billing provider for any pending renewal. You can still manage this subscription here.
        </Text> : null}
        {feedback && state.kind !== 'off' ? <Text className={feedback.kind === 'error' ? 'text-sm leading-5 text-negative' : body}>{feedback.message}</Text> : null}
      </View> : null}
      {canResume || canRestore || canRefresh || (state.kind === 'ended' && canManage) ? (
        <View className="flex-row flex-wrap gap-2">
          {state.kind === 'ended' && canManage ? <Button label="Manage Connect" variant="secondary" disabled={busy && action !== 'manage'}
            loading={action === 'manage'} onPress={() => { if (!busy) manage?.(); }} /> : null}
          {canResume ? <Button label="Resume Stripe checkout" variant="secondary" disabled={busy && action !== 'resume' && action !== 'checkout'}
            loading={action === 'resume' || action === 'checkout'} onPress={() => { if (!busy) resume?.(); }} /> : null}
          {canRefresh ? <Button label="Check plan status" variant="secondary" disabled={busy && action !== 'refresh'} loading={action === 'refresh'}
            onPress={() => { if (!busy) refresh?.(); }} /> : null}
          {canRestore ? <Button label="Restore purchase" variant="ghost" disabled={busy && action !== 'restore'} loading={action === 'restore'}
            onPress={() => { if (!busy) restore?.(); }} /> : null}
        </View>
      ) : null}
    </>
  );
  return (
    <View className="gap-3">
      {!paid && !offer ? statusActions : null}
      <View className={showPlan ? 'flex-row flex-wrap gap-3' : 'gap-3'}>
        {!paid ? free : null}
        {showPlan ? (
          <View testID="household-plan-connect" className="min-w-0 grow shrink basis-[268px] gap-3 rounded-[22px] border border-mint-200 bg-mint-50 p-4 dark:border-mint-800 dark:bg-mint-950 sm:p-5">
            <View className="gap-1">
              <Text accessibilityRole="header" aria-level={3} className={heading}>Mintea Connect</Text>
              {paid ? <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{paid.label}</Text> : null}
              {paid?.detail ? <Text className={body}>{paid.detail}</Text> : null}
              {showRenewal ? <Text className={body}>Plan price is {amount(renewalCents)} USD before tax. Check your billing provider for the next charge.</Text> : null}
            </View>
            {showQuota ? <BalanceAllowance remaining={quota} resetAt={billing.balanceResetAt} status={billing.balanceStatus} /> : null}
            {billingPrivacy ? <Text className={body}>{billingPrivacy}</Text> : null}
            {canManage ? <Button label="Manage Connect" variant="secondary" disabled={busy && action !== 'manage'} loading={action === 'manage'}
              onPress={() => { if (!busy) manage?.(); }} className="self-start" /> : null}
            {paid ? statusActions : null}
            <ConnectBenefits />
            {offer && checkout ? <CheckoutOptions offer={offer} checkout={checkout} busy={busy} opening={action === 'checkout'} /> : null}
            {paid ? <Text className={body}>{afterPaidAccess}</Text> : null}
          </View>
        ) : null}
        {paid ? free : null}
      </View>
      {offer ? statusActions : null}
      {paid || state.kind === 'pending' || state.kind === 'ended' ? <PlanResources /> : null}
      {(state.kind === 'pending' && purchaser) || missingManagement ? <PublicSupportContact kind="terms" /> : null}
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
