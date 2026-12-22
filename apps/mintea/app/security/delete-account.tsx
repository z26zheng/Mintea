import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deleteAccount, previewAccountDeletion, queryKeys, type ProfileRow } from '@mintea/core';

import { RequireAuth } from '../../components/RequireAuth';
import { Button, Card, ErrorNotice, Field, ModalHeader, Screen } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { canConfirmDeletion, deletionBlocked, deletionScopeMatches } from '../../lib/deletionReview';
import { useDismiss } from '../../lib/useDismiss';
import { removeDevicePlans } from '../../lib/usePlanningWorkspace';

export default function DeleteAccountRoute() {
  const { resume } = useLocalSearchParams<{ resume?: string }>();
  return <RequireAuth><DeletionReview resumeOnly={resume === '1'} /></RequireAuth>;
}

function DeletionReview({ resumeOnly }: { resumeOnly: boolean }) {
  const { client, session, signOut } = useAuth();
  const router = useRouter();
  const dismiss = useDismiss('/(tabs)/settings?section=access');
  const queries = useQueryClient();
  const user = session?.user.id;
  const [confirmation, setConfirmation] = useState('');
  const [completed, setCompleted] = useState<{ householdId?: string } | null>(null);
  const [finishError, setFinishError] = useState<'plans' | 'session' | null>(null);
  const [finishing, setFinishing] = useState(false);

  async function deletionCredential() {
    const { data, error } = await client.auth.getSession();
    if (error || !data.session || data.session.user.id !== user) {
      throw new Error('Your session changed. Open the deletion review again.');
    }
    return data.session.access_token;
  }

  const review = useQuery({
    queryKey: ['deletion-review', user],
    queryFn: async () => previewAccountDeletion(client, await deletionCredential()),
    enabled: Boolean(user && !completed),
    gcTime: 0,
    refetchOnWindowFocus: false,
    staleTime: 0,
    retry: false,
  });
  const preview = review.data;

  async function finish(householdId?: string, clearPlans = true) {
    setFinishing(true);
    setFinishError(null);
    try {
      if (user && clearPlans) {
        try {
          await removeDevicePlans(user, householdId);
        } catch {
          setFinishError('plans');
          return;
        }
      }
      try {
        const { data, error } = await client.auth.getSession();
        if (error) throw error;
        if (data.session && data.session.user.id !== user) return;
        if (data.session) await signOut();
        queries.clear();
        router.replace({ pathname: '/(auth)/sign-in', params: { status: 'signed-out' } });
      } catch {
        setFinishError('session');
      }
    } finally {
      setFinishing(false);
    }
  }

  const remove = useMutation({
    mutationFn: async () => {
      if (!user || !preview || !canConfirmDeletion(preview, confirmation, resumeOnly)) {
        throw new Error('Review deletion first.');
      }
      // Pin both requests to the reviewed identity if sign-in changes in another tab.
      const credential = await deletionCredential();
      const current = await previewAccountDeletion(client, credential);
      if (!deletionScopeMatches(preview, current)) {
        throw new Error('Your household or connections changed. Check the updated details before continuing.');
      }

      // Keep this identifier for local cleanup even if deletion retires the
      // financial cache. A recovery session may have no cached profile.
      const profile = queries.getQueryData<ProfileRow>(queryKeys.profile);
      const result = await deleteAccount(client, credential);
      if (result.deleted !== true) throw new Error('Deletion couldn’t be confirmed. Review the current status before retrying.');
      return { householdId: profile?.id === user ? profile.household_id : undefined };
    },
    onSuccess: async (result) => {
      setCompleted(result);
      await finish(result.householdId);
    },
    onError: () => { setConfirmation(''); void review.refetch(); },
  });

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
                loading={finishing} onPress={() => { void finish(completed.householdId, finishError === 'plans'); }} /> : null}
              {finishError === 'plans' ? <Button label="Sign out and leave plans on this device" variant="secondary"
                disabled={finishing} onPress={() => { void finish(completed.householdId, false); }} /> : null}
            </>
          ) : (
            <>
              <Text selectable className="text-sm text-ink-600 dark:text-ink-300">{session?.user.email}</Text>
              {remove.isError ? <ErrorNotice message={remove.error.message} /> : null}
              {review.isFetching ? (
                <Text className="text-sm text-ink-600 dark:text-ink-300">Checking your deletion status and bank connections…</Text>
              ) : review.isError || !preview ? (
                <ErrorNotice message="Couldn’t check your deletion details." onRetry={() => review.refetch()} />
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
                  <Button label="Check again" variant="ghost" loading={review.isFetching} onPress={() => { setConfirmation(''); void review.refetch(); }} />
                  {preview.blockedReason === 'last-owner' ? <Button label="Manage family" variant="secondary" onPress={() => router.push('/family')} /> : null}
                  {preview.blockedReason === 'shared-owned-history' ? <Button label="View accounts" variant="secondary" onPress={() => router.navigate('/(tabs)/accounts')} /> : null}
                </View>
              ) : !canConfirmDeletion(preview, 'DELETE', resumeOnly) ? (
                <ErrorNotice message="Your deletion details are incomplete. Try again." onRetry={() => review.refetch()} />
              ) : (
                <>
                  <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    {preview.outcome === 'left-household'
                      ? 'Your sign-in, private accounts, personal records and bank connections will be removed. The family will keep its shared history and other members’ data.'
                      : 'Your sign-in and entire household will be deleted, including transactions, properties, goals, bills, reports and settings.'}
                  </Text>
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
                    autoComplete="off" value={confirmation} editable={!busy} onChangeText={setConfirmation} />
                </>
              )}
              <View className="flex-row flex-wrap justify-end gap-2">
                <Button label="Cancel" variant="secondary" disabled={busy} onPress={dismiss} />
                {!review.isError && canConfirmDeletion(preview, 'DELETE', resumeOnly) ? (
                  <Button label={preview?.inProgress ? 'Resume deletion' : 'Delete permanently'} variant="danger" loading={busy}
                    disabled={review.isFetching || !canConfirmDeletion(preview, confirmation, resumeOnly)} onPress={() => remove.mutate()} />
                ) : null}
              </View>
            </>
          )}
        </Card>
      </ScrollView>
    </Screen>
  );
}
