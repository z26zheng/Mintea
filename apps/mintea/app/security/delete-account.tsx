import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAuthSessionMissingError } from '@supabase/supabase-js';
import { deleteAccount, previewAccountDeletion, queryKeys, type DeleteAccountPreview, type ProfileRow } from '@mintea/core';

import { RequireAuth } from '../../components/RequireAuth';
import { settingsAccountDeletionKey } from '../../components/settings/settingsMutations';
import { Button, Card, ErrorNotice, Field, ModalHeader, Screen } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { canConfirmDeletion, deletionBlocked, deletionScopeMatches } from '../../lib/deletionReview';
import { useDismiss } from '../../lib/useDismiss';
import { removeDevicePlans } from '../../lib/usePlanningWorkspace';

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
type CompletedDeletion = { userId: string; householdId?: string };
const changedReview = 'Your deletion details changed. Review them again before confirming.';
const changedSession = 'Your session changed. Open the deletion review again.';
const offline = 'Connect to the internet to check your deletion status.';

function DeletionReview({ resumeOnly, currentAuth }: { resumeOnly: boolean; currentAuth: RefObject<{ scope: object; signedIn: boolean }> }) {
  const { client, session, sessionScope, signOut } = useAuth();
  const focused = useIsFocused();
  const router = useRouter();
  const dismiss = useDismiss('/(tabs)/settings?section=access');
  const queries = useQueryClient();
  const user = session?.user.id;
  const reviewKey = ['deletion-review', user, useId()] as const;
  const active = useRef(false);
  const submitting = useRef(false);
  const cleanupStarted = useRef(false);
  const plansCleared = useRef(false);
  const [confirmation, setConfirmation] = useState<{ review: DeletionReviewResult; text: string } | null>(null);
  const [completed, setCompleted] = useState<CompletedDeletion | null>(null);
  const [finishError, setFinishError] = useState<'plans' | 'session' | null>(null);
  const [finishing, setFinishing] = useState(false);

  useLayoutEffect(() => {
    active.current = focused;
    return () => { active.current = false; };
  }, [focused]);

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

  function requireCurrentReview(reviewed: DeletionReviewResult) {
    if (!sameSessionScope()) throw new Error(changedSession);
    if (!onlineManager.isOnline()) throw new Error(offline);
    const state = queries.getQueryState<DeletionReviewResult>(reviewKey);
    if (!active.current || state?.fetchStatus !== 'idle' || state.status !== 'success' || state.isInvalidated || state.data !== reviewed) {
      throw new Error(changedReview);
    }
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
          await removeDevicePlans(deletion.userId, deletion.householdId);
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
    mutationFn: async ({ review: reviewed, text }: NonNullable<typeof confirmation>) => {
      if (!user || !canConfirmDeletion(reviewed.preview, text, resumeOnly)) {
        throw new Error('Review deletion first.');
      }
      requireCurrentReview(reviewed);
      // Pin both requests to the reviewed identity if sign-in changes in another tab.
      const credential = await deletionCredential();
      const current = await previewAccountDeletion(client, credential);
      if (!deletionScopeMatches(reviewed.preview, current)) throw new Error(changedReview);
      await deletionCredential();
      requireCurrentReview(reviewed);

      // Keep this identifier for local cleanup even if deletion retires the
      // financial cache. A recovery session may have no cached profile.
      const profile = queries.getQueryData<ProfileRow>(queryKeys.profile);
      const result = await deleteAccount(client, credential, reviewed.preview.reviewRevision);
      if (result.deleted !== true) throw new Error('Deletion couldn’t be confirmed. Review the current status before retrying.');
      return { userId: user, householdId: profile?.id === user ? profile.household_id : undefined };
    },
    onSuccess: async (result) => {
      if (sameSessionScope()) setCompleted(result);
      await finish(result);
    },
    onError: () => {
      if (sameSessionScope() && active.current) void review.refetch();
    },
    onSettled: () => { submitting.current = false; },
  });

  function confirmDeletion() {
    if (!active.current || !sameSessionScope() || submitting.current || !confirmation || confirmation.review !== review.data ||
        review.isFetching || !review.isSuccess || !canConfirmDeletion(preview, confirmationText, resumeOnly)) return;
    submitting.current = true;
    setConfirmation(null);
    remove.mutate(confirmation);
  }

  function refreshReview() {
    setConfirmation(null);
    remove.reset();
    void review.refetch();
  }

  const busy = remove.isPending || finishing;
  const title = completed ? 'Account deleted' : preview?.inProgress ? 'Finish deleting your account' : 'Review account deletion';

  return (
    <Screen>
      <ModalHeader title={title} onClose={() => { if (!busy) dismiss(); }} />
      <ScrollView contentContainerClassName="gap-3 p-5 sm:p-7" keyboardShouldPersistTaps="handled">
        <Card className="gap-4 p-5">
          {completed ? (
            <>
              <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                {finishError === 'plans' ? 'Your Mintea account was deleted. Saved plans on this device could not be cleared.'
                  : finishError === 'session' ? 'Your Mintea account was deleted. This device could not sign out.'
                  : 'Your Mintea account was deleted. Signing out…'}
              </Text>
              {finishError ? <Button label={finishError === 'plans' ? 'Retry cleanup and sign out' : 'Finish signing out'}
                loading={finishing} onPress={() => { void finish(completed); }} /> : null}
              {finishError === 'plans' ? <Button label="Sign out and leave plans on this device" variant="secondary"
                disabled={finishing} onPress={() => { void finish(completed, false); }} /> : null}
            </>
          ) : (
            <>
              <Text selectable className="text-sm text-ink-600 dark:text-ink-300">{session?.user.email}</Text>
              {remove.isError ? <ErrorNotice message={remove.error.message} /> : null}
              {review.isFetching ? (
                <Text className="text-sm text-ink-600 dark:text-ink-300">Checking your deletion status and bank connections…</Text>
              ) : review.isError || !preview ? (
                <ErrorNotice message={review.error?.message === offline ? offline : 'Couldn’t check your deletion details.'}
                  onRetry={refreshReview} />
              ) : resumeOnly && !preview.inProgress ? (
                <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">There is no account deletion to resume.</Text>
              ) : preview.blockedReason ? (
                <View className="gap-3">
                  <Text accessibilityRole="alert" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    {deletionBlocked[preview.blockedReason] ?? 'Deletion is paused until your account details can be verified.'}
                  </Text>
                  {preview.blockedReason === 'credit-session' ? <Button label="Open Credit center" variant="secondary" onPress={() => router.push('/credit')} /> : null}
                  {preview.blockedReason === 'savings-pending' ? <Button label="View savings goals" variant="secondary"
                    onPress={() => router.navigate({ pathname: '/(tabs)/plan', params: { section: 'goals', goalLocation: 'synced' } })} /> : null}
                  {preview.blockedReason === 'bank-review' ? <Button label="Open Bank connections" variant="secondary"
                    onPress={() => router.push({ pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } })} /> : null}
                  {preview.blockedReason === 'bank-review' || preview.blockedReason === 'household-review' ? <Button label="Open Mintea support" variant="secondary"
                    onPress={() => router.push('/help')} /> : null}
                  <Button label="Check again" variant="ghost" loading={review.isFetching} onPress={refreshReview} />
                  {preview.blockedReason === 'last-owner' ? <Button label="Manage family" variant="secondary" onPress={() => router.push('/family')} /> : null}
                  {preview.blockedReason === 'shared-owned-history' ? <Button label="View accounts" variant="secondary" onPress={() => router.navigate('/(tabs)/accounts')} /> : null}
                </View>
              ) : !canConfirmDeletion(preview, 'DELETE', resumeOnly) ? (
                <ErrorNotice message="Your deletion details couldn’t be verified. Update Mintea or refresh this page, then check again."
                  onRetry={refreshReview} />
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
                    {preview.ownedAccounts} {preview.ownedAccounts === 1 ? 'account' : 'accounts'} · {preview.connections} bank {preview.connections === 1 ? 'connection' : 'connections'}
                  </Text>
                  <Text className="text-sm leading-5 text-negative dark:text-red-300">This can’t be undone.</Text>
                  {!preview.inProgress && !resumeOnly ? <>
                    <Text className="text-sm text-ink-600 dark:text-ink-300">Download your archive and save any receipts from Activity. Export private scores and report review dates separately from Credit center. Your bill requests and transfer schedules will also be removed.</Text>
                    <Button label="Open Credit center" variant="ghost" disabled={busy} className="self-start" onPress={() => router.push('/credit')} />
                    <Button label="Export first" variant="ghost" disabled={busy} className="self-start" onPress={() => router.push('/export')} />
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
                  <Button label={preview?.inProgress ? 'Resume deletion' : 'Delete permanently'} variant="danger" loading={busy}
                    disabled={review.isFetching || !canConfirmDeletion(preview, confirmationText, resumeOnly)} onPress={confirmDeletion} />
                ) : null}
              </View>
            </>
          )}
        </Card>
      </ScrollView>
    </Screen>
  );
}
