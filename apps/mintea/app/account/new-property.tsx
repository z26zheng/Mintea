import { useReportingDate } from '../../lib/useReportingDate';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useIsFocused } from 'expo-router';
import { Keyboard, Platform, ScrollView, Text, type TextInput, View } from 'react-native';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createProperty,
  externalPropertyLookupsOpen,
  isValidIsoDate,
  parseManualAccountAmount,
  parsePropertyMeasurement,
  previewPropertyValue,
  profileQuery,
  PROPERTY_TYPES,
  firstInvalidAddressField,
  type AccountVisibility,
  type AddressMatch,
  type CreatePropertyInput,
  type PropertyType,
  type ValuePreview,
} from '@mintea/core';

import { AddressSearch } from '../../components/AddressSearch';
import { BillDateInput } from '../../components/BillDateInput';
import { RequireAuth } from '../../components/RequireAuth';
import { NewAccountAudience, useNewAccountAudience } from '../../components/family/NewAccountAudience';
import { Button, Card, ErrorNotice, Field, IconBadge, ModalHeader, Money, Screen, SegmentedControl } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { useDraftExit } from '../../components/useDraftExit';
import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { normalizeOpeningBalance } from '../../lib/manualAccountEntry';
import { useAccountFormReceipt } from '../../lib/accountAccessBoundary';
import { useDismiss } from '../../lib/useDismiss';
import { sessionStorage } from '../../lib/sessionStorage';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useAccountSaveFocus } from '../../lib/useAccountSaveFocus';
import { familySharingOpen } from '../../lib/familyLaunchScope';
import {
  createAccountRecoveryStore, findAccountCreation, newAccountCreationAttempt, waitForAccountRecoveryStorage,
  type AccountCreationAttempt, type AccountCreationScope,
} from '../../lib/accountCreationRecovery';

const SHARING: { value: AccountVisibility; label: string }[] = [
  { value: 'private', label: 'Private' }, { value: 'family', label: 'Share with household' },
];
const propertyRecovery = createAccountRecoveryStore(sessionStorage, 'property');
class RecoveryStorageUnavailable extends Error {}
class EarlierPropertyPending extends Error {}
type PropertyAttempt = { scope: AccountCreationScope; session: object; attempt: AccountCreationAttempt; withoutRecovery: boolean };
type PropertySave = PropertyAttempt & { input: CreatePropertyInput };
type PropertyCheck = { session: object; scopeKey: string; requestId: string; status: 'checking' | 'saved' | 'missing' | 'failed' };

function NewProperty() {
  const { client, session, queryViewer, sessionScope } = useAuth();
  const focused = useIsFocused();
  const { completed, finish, take, beginCreation, takeCreation } = useAccountFormReceipt('new-property');
  const lookup = useRef<View>(null);
  const inputs = useRef<Partial<Record<'name' | 'line' | 'city' | 'state' | 'postalCode' | 'value' | 'price' | 'date' | 'bedrooms' | 'bathrooms' | 'size', TextInput | null>>>({});
  type Input = keyof typeof inputs.current;
  function field(key: Input, next?: Input) {
    return {
      ref: (input: TextInput | null) => { inputs.current[key] = input; },
      ...(next ? {
        returnKeyType: 'next' as const, submitBehavior: 'submit' as const,
        onSubmitEditing: () => inputs.current[next]?.focus(),
      } : {}),
    };
  }
  const dismiss = useDismiss('/(tabs)/accounts');
  const queryClient = useQueryClient();
  const { isLarge } = useBreakpoint();
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const household = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPlaceholderData && !profile.isPaused &&
    session?.user.id === profile.data.id && queryViewer === profile.data.id
    ? profile.data : undefined;
  const scope = household ? { viewerId: household.id, householdId: household.household_id } : null;
  const scopeKey = scope && `${scope.viewerId}.${scope.householdId}`;
  const recoveryKey = ['pending-property-creation', scopeKey] as const;
  const recovery = useQuery({
    queryKey: recoveryKey,
    queryFn: () => waitForAccountRecoveryStorage(propertyRecovery.read(scope!)),
    enabled: Boolean(scope && focused), networkMode: 'always', retry: false, refetchOnMount: 'always', gcTime: 0,
  });
  const [check, setCheck] = useState<PropertyCheck | null>(null);
  const [uncertain, setUncertain] = useState<PropertyAttempt | null>(null);
  const [connectionError, setConnectionError] = useState('');
  const [forgetting, setForgetting] = useState(false);
  const checkRequest = useRef<AbortController | null>(null);
  const estimateRequest = useRef<AbortController | null>(null);
  const liveScope = useRef<{ key: string; session: object } | null>(null);
  useLayoutEffect(() => {
    liveScope.current = focused && scopeKey ? { key: scopeKey, session: sessionScope } : null;
    return () => {
      liveScope.current = null;
      checkRequest.current?.abort();
      checkRequest.current = null;
      estimateRequest.current?.abort();
      estimateRequest.current = null;
    };
  }, [focused, scopeKey, sessionScope]);
  const householdDay = useReportingDate(household?.timezone ?? 'UTC');
  const today = household ? householdDay : '';

  const [name, setName] = useState('');
  const [address, setAddress] = useState({ line: '', city: '', state: '', postalCode: '' });
  const [value, setValue] = useState('');
  const [purchasePrice, setPurchasePrice] = useState('');
  const [purchaseDate, setPurchaseDate] = useState('');
  const [visibilityChoice, setVisibility] = useState<AccountVisibility>('private');
  const visibility = familySharingOpen ? visibilityChoice : 'private';
  const audience = useNewAccountAudience(client, household, visibility);
  const [propertyType, setPropertyType] = useState<PropertyType>();
  const [bedrooms, setBedrooms] = useState('');
  const [bathrooms, setBathrooms] = useState('');
  const [squareFootage, setSquareFootage] = useState('');
  const [showLookup, setShowLookup] = useState(false);
  const [showOptional, setShowOptional] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [estimate, setEstimate] = useState<ValuePreview | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [gettingEstimate, setGettingEstimate] = useState(false);
  const saving = useRef(false);
  useLayoutEffect(() => {
    setGettingEstimate(false);
  }, [focused, scopeKey, sessionScope]);
  useLayoutEffect(() => {
    setEstimate(null);
    setEstimateError(null);
  }, [scopeKey, sessionScope]);

  const invalidAddress = firstInvalidAddressField(address);
  const addressValid = invalidAddress === null;
  const addressLine = [address.line.trim(), address.city.trim(), address.state.trim().toUpperCase(), address.postalCode.trim()].join(', ');
  const bedCount = parsePropertyMeasurement(bedrooms);
  const bathCount = parsePropertyMeasurement(bathrooms);
  const sqft = parsePropertyMeasurement(squareFootage, true);
  const measurementsValid = bedCount !== null && bathCount !== null && sqft !== null;
  const typedValue = parseManualAccountAmount(normalizeOpeningBalance(value));
  const useEstimate = externalPropertyLookupsOpen && estimate !== null && value.trim() === '';
  const waitingForEstimate = gettingEstimate && !value.trim();
  const marketValue = useEstimate ? estimate.priceCents : typedValue;
  const purchaseCents = parseManualAccountAmount(normalizeOpeningBalance(purchasePrice));
  const purchasePriceValid = !purchasePrice.trim() || (purchaseCents !== null && purchaseCents >= 0);
  const purchaseDateValid = !purchaseDate || (isValidIsoDate(purchaseDate) && purchaseDate >= '1900-01-01' && purchaseDate <= today);
  const canSave = Boolean(name.trim()) && addressValid && marketValue !== null && marketValue > 0
    && purchasePriceValid && purchaseDateValid && measurementsValid
    && (visibility === 'private' || audience.expectedReaders !== undefined);

  const create = useMutation({
    networkMode: 'always', gcTime: 0,
    onMutate: beginCreation,
    mutationFn: async ({ input, scope, session, attempt, withoutRecovery }: PropertySave) => {
      if (!withoutRecovery) {
        let reserved;
        try { reserved = await waitForAccountRecoveryStorage(propertyRecovery.reserve(scope, attempt)); }
        catch { throw new RecoveryStorageUnavailable(); }
        if (!reserved) throw new EarlierPropertyPending();
      }
      if (liveScope.current?.session !== session || liveScope.current?.key !== `${scope.viewerId}.${scope.householdId}`) {
        throw new Error('The property form changed before saving. Check the earlier save before trying again.');
      }
      return withRequestDeadline((signal) => createProperty(client, input, signal), 'Could not confirm the property save.');
    },
    onSuccess: (result, { scope, session, attempt }, defer) => {
      if (!liveScope.current) return defer?.(result.account, scope, attempt);
      if (liveScope.current.session !== session || liveScope.current.key !== `${scope.viewerId}.${scope.householdId}`) return;
      void waitForAccountRecoveryStorage(propertyRecovery.forget(scope, attempt)).catch(() => {});
      setUncertain(null);
      finish();
      return withRequestDeadline(() => queryClient.invalidateQueries(), 'Could not refresh Accounts.', 5_000).catch(() => {});
    },
    onError: (error: Error & { code?: string }, { input, ...attempt }) => {
      if (error instanceof EarlierPropertyPending) {
        setUncertain(null);
        void recovery.refetch();
        return;
      }
      if (error instanceof RecoveryStorageUnavailable) return;
      // Preserve the exact key even if this session used the one-time storage fallback.
      setUncertain(attempt);
      setCheck(null);
      if (error.code === '40001' && input.visibility === 'family') void audience.refresh();
    },
    onSettled: () => { saving.current = false; },
  });
  const currentAttempt = uncertain && uncertain.scope.viewerId === scope?.viewerId && uncertain.scope.householdId === scope.householdId &&
    uncertain.session === sessionScope ? uncertain : null;
  const pending = currentAttempt?.attempt ?? recovery.data;
  const checked = pending && check && check.requestId === pending.requestId && check.session === sessionScope && check.scopeKey === scopeKey &&
    (check.status !== 'checking' || checkRequest.current !== null) ? check.status : undefined;
  const earlierAttempt = create.error instanceof EarlierPropertyPending;
  const saveFocus = useAccountSaveFocus(focused, pending && !completed && !create.isPending && checked !== 'checking'
    ? checked ?? 'unconfirmed' : undefined);
  const inactiveConflict = checked === 'missing' && create.error?.code === '23505' && create.variables?.attempt.requestId === pending?.requestId;
  const recoveryUnavailable = recovery.isError || create.error instanceof RecoveryStorageUnavailable;
  const waitingForRecovery = !pending && recovery.isPending && !recoveryUnavailable;
  const requiresCheck = Boolean(pending && checked !== 'missing');
  const saveBlocked = !scope || waitingForRecovery || requiresCheck || forgetting || inactiveConflict || (earlierAttempt && !pending);
  const busy = create.isPending || completed;
  const exit = useDraftExit({
    dirty: !completed && Boolean([name, ...Object.values(address), value, purchasePrice, purchaseDate, bedrooms, bathrooms, squareFootage]
      .some((input) => input.trim()) || propertyType || estimate || visibility !== 'private'),
    busy: create.isPending, dismiss,
    onEscape: showLookup ? closeLookup : undefined,
    onSave: !today || showLookup || waitingForEstimate || saveBlocked || recoveryUnavailable ? undefined : submit,
    pendingSave: pending && !completed && checked !== 'saved' ? { title: 'Close this property form?', leaveLabel: 'Close form' } : undefined,
    message: pending && !completed && checked !== 'saved'
      ? 'The property may already have been added. Reopen this form or check Accounts before entering it again.'
      : 'Your unsaved property details and valuation will be cleared.',
  });

  useEffect(() => {
    if (!completed || !focused || create.isPending) return;
    const created = takeCreation();
    if (created) {
      void waitForAccountRecoveryStorage(propertyRecovery.forget(created.scope, created.attempt)).catch(() => {});
      void withRequestDeadline(() => queryClient.invalidateQueries(), 'Could not refresh Accounts.', 5_000).catch(() => {});
    }
    if (take()) dismiss();
  }, [completed, create.isPending, focused, dismiss, take, takeCreation, queryClient]);

  function closeLookup() {
    setShowLookup(false);
    if (Platform.OS === 'web') requestAnimationFrame(() => lookup.current?.focus());
  }

  function cancelEstimateRequest() {
    estimateRequest.current?.abort();
    estimateRequest.current = null;
    setGettingEstimate(false);
  }

  function invalidateEstimate() {
    cancelEstimateRequest();
    setEstimate(null);
    setEstimateError(null);
  }

  function updateAddress(field: keyof typeof address, text: string) {
    setAddress((current) => ({ ...current, [field]: text }));
    invalidateEstimate();
  }

  function chooseAddress(match: AddressMatch) {
    setAddress({ line: match.line, city: match.city ?? '', state: match.state ?? '', postalCode: match.postalCode ?? '' });
    setName((current) => current.trim() ? current : match.line.slice(0, 100));
    setShowLookup(false);
    invalidateEstimate();
    requestAnimationFrame(() => inputs.current[firstInvalidAddressField({
      line: match.line, city: match.city ?? '', state: match.state ?? '', postalCode: match.postalCode ?? '',
    }) ?? 'value']?.focus());
  }

  async function requestEstimate() {
    const reviewed = liveScope.current;
    if (!externalPropertyLookupsOpen || !reviewed || reviewed.session !== sessionScope || reviewed.key !== scopeKey || !addressValid ||
        !measurementsValid || gettingEstimate || estimateRequest.current || saving.current || busy || saveBlocked) return;
    const controller = new AbortController();
    estimateRequest.current = controller;
    const current = () => estimateRequest.current === controller && liveScope.current === reviewed;
    setGettingEstimate(true);
    setEstimateError(null);
    try {
      const next = await withRequestDeadline((signal) => previewPropertyValue(client, {
        address: addressLine, propertyType, bedrooms: bedCount, bathrooms: bathCount, squareFootage: sqft,
      }, signal), 'Could not confirm the estimate. You can enter a value manually.', 15_000, controller);
      if (current()) setEstimate(next);
    } catch (error) {
      if (current()) {
        setEstimateError(error instanceof Error ? error.message : 'Could not get an estimate. Enter a value manually.');
      }
    } finally {
      if (current()) {
        estimateRequest.current = null;
        setGettingEstimate(false);
      }
    }
  }

  async function checkProperty() {
    const reviewedScope = liveScope.current;
    if (!scope || !pending || !reviewedScope || checkRequest.current || busy) return;
    if (!onlineManager.isOnline()) {
      setConnectionError('Reconnect to check whether the property was added.');
      return;
    }
    setConnectionError('');
    const controller = new AbortController();
    checkRequest.current = controller;
    const current = () => liveScope.current === reviewedScope && checkRequest.current === controller;
    const review = { session: sessionScope, scopeKey: reviewedScope.key, requestId: pending.requestId };
    saveFocus.request();
    setCheck({ ...review, status: 'checking' });
    try {
      const account = await findAccountCreation(client, 'property', scope, pending, controller.signal);
      if (current()) setCheck({ ...review, status: account ? 'saved' : 'missing' });
    } catch {
      if (current()) setCheck({ ...review, status: 'failed' });
    } finally {
      if (checkRequest.current === controller) checkRequest.current = null;
    }
  }

  async function finishPropertyCheck(added: boolean) {
    const reviewedScope = liveScope.current;
    if (!scope || !pending || !reviewedScope || forgetting || (added ? checked !== 'saved' : !inactiveConflict)) return;
    setForgetting(true);
    try {
      await waitForAccountRecoveryStorage(propertyRecovery.forget(scope, pending));
      if (!added) {
        const remaining = await waitForAccountRecoveryStorage(propertyRecovery.read(scope));
        if (liveScope.current !== reviewedScope) return;
        queryClient.setQueryData(recoveryKey, remaining);
        setUncertain(null);
        create.reset();
        setConnectionError('');
        setCheck(null);
      }
    } catch {
      if (!added && liveScope.current === reviewedScope) setConnectionError('Could not clear the earlier property request. Try again or close this form.');
    } finally {
      setForgetting(false);
      if (added && liveScope.current === reviewedScope) {
        finish();
        void queryClient.invalidateQueries();
      }
    }
  }

  async function reloadRecovery() {
    if (!scope || busy || recovery.isFetching) return;
    const latest = await recovery.refetch();
    if (latest.isSuccess) create.reset();
  }

  function submit(withoutRecovery = false) {
    if (saving.current || busy || !focused || !household || !today || saveBlocked || !scope ||
        ((gettingEstimate || estimateRequest.current) && !value.trim()) ||
        (withoutRecovery ? !recoveryUnavailable : recoveryUnavailable)) return;
    if (visibility === 'family' && !audience.expectedReaders) return;
    setAttempted(true);
    if (!purchasePriceValid || !purchaseDateValid || !measurementsValid) setShowOptional(true);
    if (!canSave || marketValue === null) {
      const invalid: Input = !name.trim() ? 'name' : invalidAddress ?? (marketValue === null || marketValue <= 0 ? 'value'
        : !purchasePriceValid ? 'price' : !purchaseDateValid ? 'date'
          : bedCount === null ? 'bedrooms' : bathCount === null ? 'bathrooms' : 'size');
      requestAnimationFrame(() => inputs.current[invalid]?.focus());
      return;
    }
    if (!onlineManager.isOnline()) {
      setConnectionError('Reconnect before adding this property.');
      return;
    }
    setConnectionError('');
    cancelEstimateRequest();
    saving.current = true;
    saveFocus.request();
    Keyboard.dismiss();
    setShowLookup(false);
    const previous = create.variables?.scope;
    const blocked = withoutRecovery && previous?.viewerId === scope.viewerId && previous.householdId === scope.householdId
      ? create.variables?.attempt : undefined;
    const attempt = newAccountCreationAttempt(pending?.requestId ?? blocked?.requestId ??
      globalThis.crypto?.randomUUID?.() ?? ('property-' + Date.now() + '-' + Math.random().toString(36).slice(2)));
    create.mutate({ scope, session: sessionScope, attempt, withoutRecovery, input: {
      householdId: household.household_id,
      requestId: attempt.requestId,
      name: name.trim(),
      addressLine: address.line.trim(),
      city: address.city.trim(),
      state: address.state.trim().toUpperCase(),
      postalCode: address.postalCode.trim(),
      estimatedValueCents: marketValue,
      purchasePriceCents: purchaseCents,
      purchaseDate: purchaseDate || null,
      propertyType,
      bedrooms: bedCount,
      bathrooms: bathCount,
      squareFootage: sqft,
      visibility,
      ...(audience.expectedReaders ? { expectedReaders: audience.expectedReaders } : {}),
      estimate: useEstimate ? estimate : undefined,
      monthly: false,
    } });
  }

  return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Add property" subtitle="U.S. addresses only · USD values" closeDisabled={busy} onClose={exit.close} />
      {exit.confirmation}
      <ScrollView ref={saveFocus.scroll} keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4 pb-16"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'} keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}>
        {!today ? profile.isPaused ? <ErrorNotice message="Reconnect to check the household calendar." onRetry={() => void profile.refetch()} />
          : profile.isError || (profile.isFetchedAfterMount && !profile.isFetching)
            ? <ErrorNotice message="Could not verify the household calendar." onRetry={() => void profile.refetch()} />
            : <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Checking household calendar…</Text> : null}
        {connectionError ? <ErrorNotice message={connectionError} /> : null}
        {scope && waitingForRecovery ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
          Checking for an earlier property save…
        </Text> : null}
        {pending ? <Card className="items-start gap-2 p-4">
          {checked === 'saved' ? (
            <>
              <Text ref={saveFocus.message} tabIndex={-1} accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">A property from the earlier request was already added.</Text>
              <Button label="Done" onPress={() => void finishPropertyCheck(true)} loading={forgetting} />
            </>
          ) : (
            <>
              <Text ref={saveFocus.message} tabIndex={-1} accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                {inactiveConflict ? 'The earlier request can’t be reused. No active property was found for it.'
                  : checked === 'missing' ? 'No active property was found for this attempt. Saving uses the same request to avoid adding it twice.'
                  : checked === 'failed' ? 'Could not check the earlier property save. Try checking again.'
                    : 'This property may already be saved. Check before adding it again.'}
              </Text>
              <Button label="Check property save" variant="secondary" disabled={busy || checked === 'checking'} loading={checked === 'checking'}
                onPress={() => void checkProperty()} />
              {inactiveConflict ? <Button label="Start a different property" variant="ghost" loading={forgetting}
                disabled={busy} onPress={() => void finishPropertyCheck(false)} /> : null}
            </>
          )}
        </Card> : null}
        <View className={isLarge ? 'flex-row items-start gap-4' : 'gap-4'}>
          <View className={isLarge ? 'min-w-0 flex-[1.2] gap-4' : 'gap-4'}>
            <Card className="gap-4 p-4">
              <View className="flex-row items-center gap-3">
                <IconBadge name="home-outline" size={40} />
                <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Property details</Text>
              </View>
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                For a Canadian property valued in CAD, open Accounts and choose Add manual account. Choose Other asset and set the currency to CAD. This records a balance without a property address or estimates.
              </Text>
              <Field {...field('name', 'line')} label="Property name" value={name} onChangeText={setName} editable={!busy} maxLength={100}
                placeholder="Primary home" error={attempted && !name.trim() ? 'Enter a property name.' : undefined} />
              <Field {...field('line', 'city')} label="Street address" value={address.line} onChangeText={(text) => updateAddress('line', text)}
                editable={!busy} maxLength={180} placeholder="Street and unit" />
              <Field {...field('city', 'state')} label="City" value={address.city} onChangeText={(text) => updateAddress('city', text)}
                editable={!busy} maxLength={100} />
              <View className="flex-row gap-3">
                <Field {...field('state', 'postalCode')} label="State (two letters)" value={address.state} onChangeText={(text) => updateAddress('state', text)}
                  editable={!busy} maxLength={2} autoCapitalize="characters" placeholder="CA" className="min-w-0 flex-1" />
                <Field {...field('postalCode', 'value')} label="ZIP code" value={address.postalCode} onChangeText={(text) => updateAddress('postalCode', text)}
                  editable={!busy} maxLength={10} placeholder="12345" className="min-w-0 flex-1" />
              </View>
              {attempted && !addressValid ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">
                Enter the street, city, valid US state code, and ZIP code.
              </Text> : null}
              {externalPropertyLookupsOpen && (showLookup ? <AddressSearch onSelect={chooseAddress} onClose={closeLookup} /> : (
                <Button ref={lookup} label="Look up address (optional)" variant="secondary" disabled={busy} onPress={() => setShowLookup(true)} />
              ))}
            </Card>

            <Card className="gap-3 p-4">
              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
                {familySharingOpen ? 'Sharing' : 'Property visibility'}
              </Text>
              {familySharingOpen ? <SegmentedControl disabled={busy} options={SHARING} value={visibility} onChange={(next) => { if (!busy) setVisibility(next); }} />
                : <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">Only you can see this property’s address, value, and history.</Text>}
              {visibility === 'family' ? <NewAccountAudience audience={audience} busy={busy} records="this property’s address, value, and history" /> : null}
            </Card>
          </View>

          <View className={isLarge ? 'min-w-0 flex-1 gap-4' : 'gap-4'}>
            <Card className="gap-4 p-4">
              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Market value</Text>
              <Field {...field('value')} label="Property value (USD)" value={value} onChangeText={setValue}
                editable={!busy} inputMode="decimal" keyboardType="decimal-pad" maxLength={24}
                placeholder={estimate ? 'Leave blank to use the estimate' : '0.00'}
                error={attempted && (marketValue === null || marketValue <= 0) ? 'Enter a positive amount in USD with up to two decimal places.' : undefined} />
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                {externalPropertyLookupsOpen
                  ? 'Enter your own value for free. For a one-time estimate, RentCast receives this address and any property type and measurements you enter. Monthly estimates are unavailable for new properties.'
                  : 'Address lookup and property estimates are paused. Enter the address and your own value.'}
              </Text>
              {externalPropertyLookupsOpen ? <Button label="Send address to RentCast" variant="secondary" onPress={() => void requestEstimate()}
                disabled={!addressValid || !measurementsValid || busy || saveBlocked || !focused} loading={gettingEstimate} /> : null}
              {gettingEstimate ? <Button label="Cancel estimate request" variant="ghost" onPress={cancelEstimateRequest} /> : null}
              {estimateError ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-sm text-red-700 dark:text-red-300">{estimateError}</Text> : null}
              {estimate ? (
                <View className="gap-2 rounded-xl bg-mint-50 p-3 dark:bg-mint-950/50">
                  <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-900 dark:text-mint-200">RentCast estimate</Text>
                  <Money cents={estimate.priceCents} currency="USD" size="xl" />
                  {estimate.lowCents !== null && estimate.highCents !== null ? (
                    <View className="flex-row flex-wrap gap-2">
                      <Money cents={estimate.lowCents} currency="USD" size="sm" />
                      <Text className="text-xs text-ink-600 dark:text-ink-400">to</Text>
                      <Money cents={estimate.highCents} currency="USD" size="sm" />
                    </View>
                  ) : null}
                  {!useEstimate ? (
                    <Button label="Use RentCast estimate" variant="secondary" disabled={busy} onPress={() => setValue('')} />
                  ) : null}
                </View>
              ) : null}
            </Card>

            <Card className="gap-3 p-4">
              <Button label={showOptional ? 'Hide purchase and property details' : 'Add purchase and property details'} variant="secondary"
                disabled={busy} onPress={() => setShowOptional(!showOptional)} />
              {showOptional ? (
                <>
                  <Field {...field('price', 'date')} label="Purchase price (USD)" value={purchasePrice} onChangeText={setPurchasePrice}
                    editable={!busy} inputMode="decimal" maxLength={24}
                    error={!purchasePriceValid ? 'Enter a non-negative amount with up to two decimal places.' : undefined} />
                  {today ? <BillDateInput {...field('date')} label="Purchase date" value={purchaseDate} today={today} min="1900-01-01"
                    max={today} optional editable={!busy} onChange={(date) => { if (!busy) setPurchaseDate(date); }}
                    error={!purchaseDateValid ? 'Enter a valid date from 1900 through today.' : undefined} /> : null}
                  <Text className="text-xs leading-4 text-ink-600 dark:text-ink-400">A purchase price and date add estimated historical values to Net Worth.</Text>
                  <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Property type</Text>
                  <View className="flex-row flex-wrap gap-2">
                    {PROPERTY_TYPES.map((type) => (
                      <Button key={type} label={type} variant={propertyType === type ? 'primary' : 'secondary'}
                        disabled={busy} onPress={() => { setPropertyType(propertyType === type ? undefined : type); invalidateEstimate(); }} />
                    ))}
                  </View>
                  <View className="flex-row flex-wrap gap-3">
                    <Field {...field('bedrooms', 'bathrooms')} label="Bedrooms" value={bedrooms} onChangeText={(text) => { setBedrooms(text); invalidateEstimate(); }}
                      editable={!busy} inputMode="decimal" maxLength={5} className="min-w-[88px] flex-1"
                      error={bedCount === null ? 'Use up to one decimal.' : undefined} />
                    <Field {...field('bathrooms', 'size')} label="Bathrooms" value={bathrooms} onChangeText={(text) => { setBathrooms(text); invalidateEstimate(); }}
                      editable={!busy} inputMode="decimal" maxLength={5} className="min-w-[88px] flex-1"
                      error={bathCount === null ? 'Use up to one decimal.' : undefined} />
                    <Field {...field('size')} label="Square feet" value={squareFootage} onChangeText={(text) => { setSquareFootage(text); invalidateEstimate(); }}
                      editable={!busy} inputMode="numeric" maxLength={10} className="min-w-[88px] flex-1"
                      error={sqft === null ? 'Use a positive whole number.' : undefined} />
                  </View>
                </>
              ) : null}
            </Card>

            {create.error && !recoveryUnavailable && !earlierAttempt && (!pending || checked === 'missing') ? <ErrorNotice message={create.error.message} /> : null}
            {scope && (recoveryUnavailable || (earlierAttempt && !pending)) ? <View className="items-start gap-2">
              <ErrorNotice message={earlierAttempt ? 'Check the earlier property save before adding another.'
                : 'Property recovery storage is unavailable. Check Accounts before adding a property again if confirmation is interrupted.'} />
              <Button label="Retry recovery storage" variant="secondary" disabled={busy || recovery.isFetching} onPress={() => void reloadRecovery()} />
              {recoveryUnavailable && !earlierAttempt ? (
                <Button label="Add property without recovery" variant="secondary" onPress={() => submit(true)} disabled={saveBlocked || busy || !today || waitingForEstimate} />
              ) : null}
            </View> : null}
            {attempted && !canSave ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">Review the property details and value before saving.</Text> : null}
            <Button label="Add property" onPress={() => submit()} loading={busy} disabled={saveBlocked || recoveryUnavailable || !today || waitingForEstimate ||
              (visibility === 'family' && !audience.expectedReaders)} />
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

export default function NewPropertyRoute() {
  return <RequireAuth><NewProperty /></RequireAuth>;
}
