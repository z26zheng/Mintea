import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { useIsFocused, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAuthSessionMissingError } from '@supabase/supabase-js';
import { deleteAccount, previewAccountDeletion, queryKeys, type DeleteAccountPreview, type ProfileRow } from '@mintea/core';

import { RequireAuth } from '../../components/RequireAuth';
import { settingsAccountDeletionKey } from '../../components/settings/settingsMutations';
import { Button, Card, ErrorNotice, Field, ModalHeader, Screen } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { canConfirmDeletion, deletionBlocked, deletionScopeMatches } from '../../lib/deletionReview';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useRouteModal } from '../../lib/routeModal';
import { useDismiss } from '../../lib/useDismiss';
import { readDevicePlanCleanup, rememberDevicePlanCleanup, removeDevicePlans } from '../../lib/usePlanningWorkspace';

export default function DeleteAccountRoute() {
  const { resume } = useLocalSearchParams<{ resume?: string }>();
  const { session, sessionScope } = useAuth();
  const auth = { scope: sessionScope, signedIn: session !== null };
  const currentAuth = useRef(auth);
  currentAuth.current = auth;
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (scene.scope !== sessionScope) {
    setScene({ scope: sessionScope, revision: scene.revision + 1 });
    return null;
  }
  return <RequireAuth><DeletionReview key={scene.revision} resumeOnly={resume === '1'} currentAuth={currentAuth} /></RequireAuth>;
}

type DeletionReviewResult = { preview: DeleteAccountPreview };
type Confirmation = { review: DeletionReviewResult; text: string };
type CompletedDeletion = { userId: string; householdId?: string };
class UnverifiedDevicePlanCleanup extends Error {}
const changedReview = 'Your deletion details changed. Review them again before confirming.';
const changedSession = 'Your session changed. Open the deletion review again.';
const offline = 'Connect to the internet to check your deletion status.';
const bankConnections = { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } } as const;
const accounts = Platform.OS === 'ios' ? { pathname: '/(tabs)/accounts', params: { fromDeletionReview: '1' } } as const : '/(tabs)/accounts';
const banks = Platform.OS === 'ios'
  ? { ...bankConnections, params: { ...bankConnections.params, fromDeletionReview: '1' } } : bankConnections;
const devicePlans = {
  pathname: '/(tabs)/plan',
  params: { section: 'goals', goalLocation: 'local', ...(Platform.OS === 'ios' ? { fromDeletionReview: '1' } : {}) },
} as const;

function DeletionReview({ resumeOnly, currentAuth }: { resumeOnly: boolean; currentAuth: RefObject<{ scope: object; signedIn: boolean }> }) {
  const { client, session, sessionScope, signOut } = useAuth();
  const focused = useIsFocused();
  const router = useRouter();
  const openRouteModal = useRouteModal();
  const titleRef = useRef<Text>(null);
  const deletionHelpOpener = useRef<View>(null);
  const creditOpener = useRef<View>(null);
  const familyOpener = useRef<View>(null);
  const exportOpener = useRef<View>(null);
  const dismiss = useDismiss('/(tabs)/settings?section=access');
  const queries = useQueryClient();
  const user = session?.user.id;
  const reviewKey = ['deletion-review', user, useId()] as const;
  const active = useRef(false);
  const submitting = useRef(false);
  const refreshAfterPlan = useRef(false);
  const cleanupStarted = useRef(false);
  const plansCleared = useRef(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [completed, setCompleted] = useState<CompletedDeletion | null>(null);
  const [finishError, setFinishError] = useState<'plans' | 'session' | null>(null);
  const [finishing, setFinishing] = useState(false);

  function sameSessionScope() {
    return currentAuth.current.scope === sessionScope;
  }

  async function deletionCredential() {
    if (!onlineManager.isOnline()) throw new Error(offline);
    if (!sameSessionScope()) throw new Error(changedSession);
    const { data, error } = await client.auth.getSession();
    if (error || !data.session || data.session.user.id !== user ||
        data.session.access_token !== session?.access_token || !sameSessionScope()) {
      throw new Error(changedSession);
    }
    return data.session.access_token;
  }

  const review = useQuery({
    queryKey: reviewKey,
    queryFn: async (): Promise<DeletionReviewResult> => ({ preview: await previewAccountDeletion(client, await deletionCredential()) }),
    enabled: Boolean(user && !completed),
    // A refetch creates a new review even when its server revision is unchanged.
    structuralSharing: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: 'always',
    networkMode: 'always',
    staleTime: 0,
    retry: false,
  });
  const preview = review.data?.preview;
  const confirmationText = confirmation && confirmation.review === review.data ? confirmation.text : '';

  useLayoutEffect(() => {
    active.current = focused;
    if (!focused) {
      setConfirmation(null);
    } else if (refreshAfterPlan.current) {
      refreshAfterPlan.current = false;
      void review.refetch();
    }
    return () => { active.current = false; };
  }, [focused, review.refetch]);

  function requireCurrentReview(reviewed: DeletionReviewResult) {
    if (!sameSessionScope()) throw new Error(changedSession);
    if (!onlineManager.isOnline()) throw new Error(offline);
    const state = queries.getQueryState<DeletionReviewResult>(reviewKey);
    if (!active.current || state?.fetchStatus !== 'idle' || state.status !== 'success' || state.isInvalidated || state.data !== reviewed) {
      throw new Error(changedReview);
    }
  }

  async function devicePlanHousehold(userId: string) {
    if (Platform.OS === 'web') return undefined;
    const cached = queries.getQueryData<ProfileRow>(queryKeys.profile);
    if (cached?.id === userId && cached.household_id) return cached.household_id;
    const result = await withRequestDeadline(
      async (signal) => client.from('profiles').select('id,household_id').eq('id', userId).abortSignal(signal).maybeSingle(),
      'Could not check this device’s older plans.', 5_000,
    ).catch(() => null);
    if (!result?.error && result?.data?.id === userId) return result.data.household_id || undefined;
  }

  async function finish(deletion: CompletedDeletion, clearPlans = true) {
    if (cleanupStarted.current || (!sameSessionScope() && currentAuth.current.signedIn)) return;
    cleanupStarted.current = true;
    if (sameSessionScope()) {
      setFinishing(true);
      setFinishError(null);
    }
    try {
      // The deletion response identifies the owner of these keys. An SDK
      // refresh can sign out the deleted account before the screen can retry.
      if (clearPlans && !plansCleared.current) {
        try {
          await withRequestDeadline(() => removeDevicePlans(deletion.userId, deletion.householdId),
            'Saved plan cleanup could not be confirmed.', 10_000);
          plansCleared.current = true;
        } catch {
          if (sameSessionScope()) setFinishError('plans');
          return;
        }
      }
      if (!sameSessionScope()) return;
      const { data, error } = await client.auth.getSession();
      if (!sameSessionScope()) return;
      if (error && !isAuthSessionMissingError(error) && error.code !== 'refresh_token_not_found') throw error;
      if (data.session && data.session.access_token !== session?.access_token) throw new Error(changedSession);
      if (data.session) await signOut();
      if (!sameSessionScope()) return;
      queries.clear();
      router.replace({ pathname: '/(auth)/sign-in', params: { status: 'signed-out' } });
    } catch {
      if (sameSessionScope()) setFinishError('session');
    } finally {
      cleanupStarted.current = false;
      if (sameSessionScope()) setFinishing(false);
    }
  }

  const remove = useMutation({
    mutationKey: settingsAccountDeletionKey,
    networkMode: 'always',
    retry: false,
    mutationFn: async ({ review: reviewed, text, allowUnverifiedCleanup }: Confirmation & { allowUnverifiedCleanup: boolean }) => {
      if (!user || !canConfirmDeletion(reviewed.preview, text, resumeOnly)) {
        throw new Error('Review deletion first.');
      }
      requireCurrentReview(reviewed);
      // Capture the household for legacy device-plan cleanup before deletion can remove the profile.
      const householdId = await devicePlanHousehold(user);
      const cleanupHouseholdId = householdId ?? (Platform.OS === 'web'
        ? undefined : await readDevicePlanCleanup(user).catch(() => undefined));
      // Pin both requests to the reviewed identity if sign-in changes in another tab.
      const credential = await deletionCredential();
      requireCurrentReview(reviewed);
      if (Platform.OS !== 'web' && !cleanupHouseholdId && !allowUnverifiedCleanup) {
        throw new UnverifiedDevicePlanCleanup('Mintea couldn’t check for older plans on this device. Try deleting again to recheck. If you continue without this check, older plan data may remain on this device after your account is deleted.');
      }
      const current = await previewAccountDeletion(client, credential);
      if (!deletionScopeMatches(reviewed.preview, current)) throw new Error(changedReview);
      if (householdId) {
        // Keep the legacy cleanup target if a retry has only an Auth identity left.
        await withRequestDeadline(() => rememberDevicePlanCleanup(user, householdId),
          'Could not save the cleanup details for this device.', 3_000).catch(() => {});
      }
      await deletionCredential();
      requireCurrentReview(reviewed);

      const result = await deleteAccount(client, credential, reviewed.preview.reviewRevision);
      if (result.deleted !== true) throw new Error('Deletion couldn’t be confirmed. Review the current status before retrying.');
      return { userId: user, householdId: cleanupHouseholdId };
    },
    onSuccess: async (result) => {
      if (sameSessionScope()) setCompleted(result);
      await finish(result);
    },
    onError: (error) => {
      if (!(error instanceof UnverifiedDevicePlanCleanup) && sameSessionScope() && active.current) void review.refetch();
    },
    onSettled: () => { submitting.current = false; },
  });

  const needsCleanupDecision = remove.error instanceof UnverifiedDevicePlanCleanup;

  function confirmDeletion(allowUnverifiedCleanup = false) {
    if (!active.current || !sameSessionScope() || submitting.current || !confirmation || confirmation.review !== review.data ||
        review.isFetching || !review.isSuccess || !canConfirmDeletion(preview, confirmationText, resumeOnly) ||
        (allowUnverifiedCleanup && !needsCleanupDecision)) return;
    submitting.current = true;
    setConfirmation(null);
    remove.mutate({ ...confirmation, allowUnverifiedCleanup });
  }

  function refreshReview() {
    setConfirmation(null);
    remove.reset();
    void review.refetch();
  }

  function openReviewDestination(destination: Href, opener?: View | null) {
    if (!active.current || !sameSessionScope() || submitting.current) return;
    active.current = false;
    if (destination === devicePlans) refreshAfterPlan.current = true;
    setConfirmation(null);
    if (opener === undefined) router.push(destination);
    else openRouteModal(destination, opener, () => titleRef.current);
  }

  const busy = remove.isPending || finishing;
  const title = completed ? 'Account deleted' : preview?.inProgress ? 'Finish deleting your account' : 'Review account deletion';
  const deletionHelp = <Button ref={deletionHelpOpener} label="Get help with deletion" variant="secondary"
    onPress={() => openReviewDestination('/delete-account', deletionHelpOpener.current)} />;

  return (
    <Screen>
      <ModalHeader title={title} titleRef={titleRef} onClose={() => { if (!busy) dismiss(); }} />
      <ScrollView contentContainerClassName="gap-3 p-5 sm:p-7" keyboardShouldPersistTaps="handled">
        <Card className="gap-4 p-5">
          {completed ? (
            <>
              <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                {finishError === 'plans' ? 'Your Mintea account was deleted. Mintea couldn’t confirm that saved plans were cleared from this device.'
                  : finishError === 'session' ? 'Your Mintea account was deleted. This device could not sign out.'
                  : 'Your Mintea account was deleted. Signing out…'}
              </Text>
              {finishError ? <Button label={finishError === 'plans' ? 'Retry cleanup and sign out' : 'Finish signing out'}
                loading={finishing} onPress={() => { void finish(completed); }} /> : null}
              {finishError === 'plans' ? <Button label="Sign out without confirming cleanup" variant="secondary"
                disabled={finishing} onPress={() => { void finish(completed, false); }} /> : null}
            </>
          ) : (
            <>
              <Text selectable className="text-sm text-ink-600 dark:text-ink-300">{session?.user.email}</Text>
              {remove.isError ? <ErrorNotice message={remove.error.message} /> : null}
              {review.isFetching ? (
                <Text className="text-sm text-ink-600 dark:text-ink-300">Checking your deletion status and bank connections…</Text>
              ) : review.isError || !preview ? (
                <>
                  <ErrorNotice message={review.error?.message === offline ? offline : 'Couldn’t check your deletion details.'}
                    onRetry={refreshReview} />
                  {deletionHelp}
                </>
              ) : resumeOnly && !preview.inProgress ? (
                <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">There is no account deletion to resume.</Text>
              ) : preview.blockedReason ? (
                <View className="gap-3">
                  <Text accessibilityRole="alert" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    {deletionBlocked[preview.blockedReason] ?? 'Deletion is paused until your account details can be verified.'}
                  </Text>
                  {preview.blockedReason === 'credit-session' ? <Button ref={creditOpener} label="Open Credit center" variant="secondary"
                    onPress={() => openReviewDestination('/credit', creditOpener.current)} /> : null}
                  {preview.blockedReason === 'savings-pending' ? <Button label="View savings goals" variant="secondary"
                    onPress={() => router.navigate({ pathname: '/(tabs)/plan', params: { section: 'goals', goalLocation: 'synced' } })} /> : null}
                  {preview.blockedReason === 'bank-review' ? <Button label="Open Bank connections" variant="secondary"
                    onPress={() => openReviewDestination(banks)} /> : null}
                  {preview.blockedReason === 'bank-review' || preview.blockedReason === 'household-review' ||
                    preview.blockedReason === 'inconsistent-ownership' ? deletionHelp : null}
                  <Button label="Check again" variant="ghost" loading={review.isFetching} onPress={refreshReview} />
                  {preview.blockedReason === 'last-owner' ? <Button ref={familyOpener} label="Manage family" variant="secondary"
                    onPress={() => openReviewDestination('/family', familyOpener.current)} /> : null}
                  {preview.blockedReason === 'shared-owned-history' ? <Button label="View accounts" variant="secondary"
                    onPress={() => openReviewDestination(accounts)} /> : null}
                </View>
              ) : !canConfirmDeletion(preview, 'DELETE', resumeOnly) ? (
                <>
                  <ErrorNotice message="Your deletion details couldn’t be verified. Update Mintea or refresh this page, then check again."
                    onRetry={refreshReview} />
                  {deletionHelp}
                </>
              ) : (
                <>
                  <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    {preview.outcome === 'left-household'
                      ? 'Your sign-in, accounts, personal records and bank connections will be permanently removed, including accounts still available to restore. Other members keep their accounts and shared household history.'
                      : 'Your sign-in and entire household will be deleted, including transactions, properties, goals, bills, reports and settings.'}
                  </Text>
                  {preview.outcome === 'left-household' ? (
                    <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                      Bills based on your payments or card statements will be removed with those records. Other members’ manually entered bills linked to your accounts will move to Bills → Manage → Hidden.
                    </Text>
                  ) : null}
                  <Text className="text-sm font-semibold leading-5 text-ink-900 dark:text-ink-50">
                    This review covers {preview.ownedAccounts} {preview.ownedAccounts === 1 ? 'account' : 'accounts'} and {preview.connections} bank {preview.connections === 1 ? 'connection' : 'connections'}.
                  </Text>
                  <Text className="text-sm leading-5 text-negative dark:text-red-300">This can’t be undone.</Text>
                  {!preview.inProgress && !resumeOnly ? <>
                    {preview.ownedAccounts > 0 || preview.connections > 0 ? (
                      <View className="gap-1">
                        <Text className="text-sm text-ink-600 dark:text-ink-300">Use the links below to review individual records, then return here to confirm.</Text>
                        {preview.ownedAccounts > 0 ? <Button label="View accounts" variant="ghost" disabled={busy} className="self-start"
                          onPress={() => openReviewDestination(accounts)} /> : null}
                        {preview.connections > 0 ? <Button label="View bank connections" variant="ghost" disabled={busy} className="self-start"
                          onPress={() => openReviewDestination(banks)} /> : null}
                      </View>
                    ) : null}
                    <Text className="text-sm text-ink-600 dark:text-ink-300">Download your archive and save any receipts from Activity. Export private scores and report review dates separately from Credit center. Your bill requests and transfer schedules will also be removed.</Text>
                    <Button ref={creditOpener} label="Open Credit center" variant="ghost" disabled={busy} className="self-start"
                      onPress={() => openReviewDestination('/credit', creditOpener.current)} />
                    <Button ref={exportOpener} label="Export first" variant="ghost" disabled={busy} className="self-start"
                      onPress={() => openReviewDestination('/export', exportOpener.current)} />
                    {Platform.OS !== 'web' ? (
                      <View className="gap-1">
                        <Text className="text-sm text-ink-600 dark:text-ink-300">
                          Saved copies of local goals and cash flow scenarios may remain if this device can’t confirm deletion.
                          To remove them first, choose Turn off device saving in Plan, then Remove device copies.
                        </Text>
                        <Button label="Open device plans" variant="ghost" disabled={busy} className="self-start"
                          onPress={() => openReviewDestination(devicePlans)} />
                      </View>
                    ) : null}
                  </> : null}
                  <Field label="Type DELETE to confirm" autoCapitalize="characters" autoCorrect={false}
                    autoComplete="off" value={confirmationText} editable={!busy} onChangeText={(text) => {
                      if (review.data) setConfirmation({ review: review.data, text });
                    }} />
                </>
              )}
              <View className="flex-row flex-wrap justify-end gap-2">
                <Button label="Cancel" variant="secondary" disabled={busy} onPress={dismiss} />
                {!review.isError && canConfirmDeletion(preview, 'DELETE', resumeOnly) ? (
                  <>
                    {needsCleanupDecision ? <Button label="Delete without verifying device cleanup" variant="danger"
                      accessibilityHint="Older plan data may stay on this device after deletion."
                      disabled={busy || review.isFetching || !canConfirmDeletion(preview, confirmationText, resumeOnly)}
                      onPress={() => confirmDeletion(true)} /> : null}
                    <Button label={needsCleanupDecision ? 'Retry deletion with cleanup check' : preview?.inProgress ? 'Resume deletion' : 'Delete permanently'}
                      variant={needsCleanupDecision ? 'secondary' : 'danger'} loading={busy}
                      disabled={review.isFetching || !canConfirmDeletion(preview, confirmationText, resumeOnly)}
                      onPress={() => confirmDeletion()} />
                  </>
                ) : null}
              </View>
            </>
          )}
        </Card>
      </ScrollView>
    </Screen>
  );
}
