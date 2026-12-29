import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { useIsFocused, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAuthSessionMissingError } from '@supabase/supabase-js';
import { deleteAccount, previewAccountDeletion, queryKeys, recoverDevicePlanSaving, type DeleteAccountPreview, type ProfileRow } from '@mintea/core';

import { RequireAuth } from '../../components/RequireAuth';
import { Switch } from '../../components/Switch';
import { settingsAccountDeletionKey } from '../../components/settings/settingsMutations';
import { Button, Card, ErrorNotice, Field, ModalHeader, Screen } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { canConfirmDeletion, deletionBlocked, deletionScopeMatches, isDeletionStatus } from '../../lib/deletionReview';
import { checkDeletionReceipt, deletionReceiptLogin, forgetDeletionReceipt, readDeletionReceiptDetails, rememberDeletionReceipt } from '../../lib/deletionReceipt';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useRouteModal } from '../../lib/routeModal';
import { useDismiss } from '../../lib/useDismiss';
import {
  beginDevicePlanRemoval, clearUnconfirmedDeviceRemoval, finishDevicePlanRemoval, getUnconfirmedDeviceRemovalGeneration,
  hasUnconfirmedDeviceRemoval, readDevicePlanCleanup, rememberDevicePlanCleanup, removeDevicePlans, restoreDevicePlanPause,
} from '../../lib/usePlanningWorkspace';

type DeletionStatus = 'preparing' | 'not-sent' | 'pending' | 'unconfirmed' | 'deleted';
type DeviceDeletion = { attempt: object; status: DeletionStatus; cleared: boolean };
type TrackDeletion = (status: DeletionStatus, cleared: boolean) => (status: DeletionStatus, cleared?: boolean) => void;
const deviceCopiesRemoved = 'Saved copies of local goals and cash flow scenarios were removed from this device.';
const unconfirmedDeletion = 'Mintea couldn’t confirm account deletion.';
const deletionDeadlineMs = 60_000;
const reviewTimeout = 'Mintea couldn’t verify your deletion details in time. Check again before confirming.';
const statusTitles: Record<DeletionStatus, string> = {
  preparing: 'Checking deletion details…',
  'not-sent': 'Deletion request not sent',
  pending: 'Checking account deletion…',
  unconfirmed: 'Account deletion unconfirmed',
  deleted: 'Account deleted',
};

export default function DeleteAccountRoute() {
  const { resume } = useLocalSearchParams<{ resume?: string }>();
  const { session, sessionScope } = useAuth();
  const router = useRouter();
  const auth = { scope: sessionScope, signedIn: session !== null };
  const currentAuth = useRef(auth);
  currentAuth.current = auth;
  const [scene, setScene] = useState(() => ({ scope: sessionScope, revision: 0 }));
  const [deviceDeletion, setDeviceDeletion] = useState<DeviceDeletion | null>(null);
  if (scene.scope !== sessionScope) {
    setScene({ scope: sessionScope, revision: scene.revision + 1 });
    if (session) setDeviceDeletion(null);
    return null;
  }

  const trackDeviceDeletion: TrackDeletion = (initial, cleared) => {
    const attempt = {};
    setDeviceDeletion({ attempt, status: initial, cleared });
    return (status, cleaned) => setDeviceDeletion((current) =>
      current?.attempt === attempt ? { attempt, status, cleared: cleaned ?? current.cleared } : current);
  };

  if (!session && deviceDeletion) {
    const title = statusTitles[deviceDeletion.status];
    return (
      <Screen standalone>
        <ModalHeader title={title} onClose={() => router.replace('/(auth)/sign-in')} />
        <ScrollView contentContainerClassName="p-5">
          <Card className="gap-4 p-5">
            <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
              {title}{' '}{deviceDeletion.cleared ? deviceCopiesRemoved : 'Removal of device plans hasn’t been confirmed.'}
            </Text>
            {deviceDeletion.status === 'unconfirmed' || !deviceDeletion.cleared ? (
              <Button label={deviceDeletion.status === 'unconfirmed' ? 'Check deletion status' : 'Get help with deletion'}
                onPress={() => router.push('/delete-account')} />
            ) : null}
            <Button label="Go to sign in" variant="secondary" onPress={() => router.replace('/(auth)/sign-in')} />
          </Card>
        </ScrollView>
      </Screen>
    );
  }

  return <RequireAuth><DeletionReview key={scene.revision} resumeOnly={resume === '1'} currentAuth={currentAuth}
    trackDeviceDeletion={trackDeviceDeletion} deviceDeletionStatus={deviceDeletion?.status}
    clearDeviceDeletion={() => setDeviceDeletion(null)} /></RequireAuth>;
}

type DeletionReviewResult = { preview: DeleteAccountPreview; pauseUnreadable: boolean };
type CleanupChoice = 'after' | 'before' | 'unverified';
type Confirmation = { review: DeletionReviewResult; text: string; cleanup: CleanupChoice };
type CompletedDeletion = {
  userId: string; householdId?: string; deviceCopiesRemoved: boolean; receipt?: string | null; report?: ReturnType<TrackDeletion>;
};
class UnverifiedDevicePlanCleanup extends Error {}
const changedReview = 'Your deletion details changed. Review them again before confirming.';
const changedSession = 'Your session changed. Open the deletion review again.';
const offline = 'Connect to the internet to check your deletion status.';
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();
// Transport, storage and response parsing errors can contain private details.
// Keep explicit instructions, otherwise let the fresh review guide the next step.
const publicDeletionErrors = new Set([
  changedReview, changedSession, offline, reviewTimeout,
  'Device plan saving changed. Review your plans again.',
  'Could not save the deletion status on this device.',
  'Could not save the deletion status on this device. Try again.',
  'Mintea couldn’t confirm your deletion details. Review them again before confirming.',
  'Update Mintea and review your account before confirming deletion.',
  'A bank connection could not be disconnected. Your account data is still here. Retry deletion.',
  'Receipt cleanup is pending. Retry deletion.',
  'Your financial data was removed. Retry to finish deleting your sign-in.',
]);

function deletionErrorMessage(error: unknown, hasStatusAction: boolean) {
  if (error instanceof UnverifiedDevicePlanCleanup || (error instanceof Error && publicDeletionErrors.has(error.message))) {
    return error.message;
  }
  return hasStatusAction ? null : 'Mintea couldn’t verify the result. Review your deletion status before trying again.';
}

const bankConnections = { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } } as const;
const accounts = Platform.OS === 'ios' ? { pathname: '/(tabs)/accounts', params: { fromDeletionReview: '1' } } as const : '/(tabs)/accounts';
const banks = Platform.OS === 'ios'
  ? { ...bankConnections, params: { ...bankConnections.params, fromDeletionReview: '1' } } : bankConnections;
const reviewGoals = (goalLocation: 'local' | 'synced') => ({
  pathname: '/(tabs)/plan',
  params: { section: 'goals', goalLocation, ...(Platform.OS === 'ios' ? { fromDeletionReview: '1' } : {}) },
} as const);
const devicePlans = reviewGoals('local');
const syncedGoals = reviewGoals('synced');

function DeletionReview({ resumeOnly, currentAuth, trackDeviceDeletion, deviceDeletionStatus, clearDeviceDeletion }: {
  resumeOnly: boolean;
  currentAuth: RefObject<{ scope: object; signedIn: boolean }>;
  trackDeviceDeletion: TrackDeletion;
  deviceDeletionStatus?: DeletionStatus;
  clearDeviceDeletion: () => void;
}) {
  const { client, session, sessionScope, isCurrentSession, signOut } = useAuth();
  const focused = useIsFocused();
  const router = useRouter();
  const openRouteModal = useRouteModal();
  const titleRef = useRef<Text>(null);
  const deletionHelpOpener = useRef<View>(null);
  const retentionOpener = useRef<View>(null);
  const creditOpener = useRef<View>(null);
  const familyOpener = useRef<View>(null);
  const exportOpener = useRef<View>(null);
  const dismiss = useDismiss('/(tabs)/settings?section=access');
  const queries = useQueryClient();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const user = session?.user.id;
  const reviewKey = ['deletion-review', user, useId()] as const;
  const active = useRef(false);
  const submitting = useRef(false);
  const checkingStatus = useRef(false);
  const refreshAfterPlan = useRef(false);
  const cleanupStarted = useRef(false);
  const plansCleared = useRef(false);
  const currentConfirmation = useRef<Confirmation | null>(null);
  const inputVersion = useRef(0);
  const renderedInputVersion = inputVersion.current;
  const [confirmation, setRenderedConfirmation] = useState<Confirmation | null>(null);
  const [completed, setCompleted] = useState<CompletedDeletion | null>(null);
  const [removedDeviceCopies, setRemovedDeviceCopies] = useState(false);
  const [statusUnverified, setStatusUnverified] = useState(false);
  const [statusPending, setStatusPending] = useState(false);
  const [finishError, setFinishError] = useState<'plans' | 'session' | null>(null);
  const [finishing, setFinishing] = useState(false);

  function sameSessionScope() {
    return currentAuth.current.scope === sessionScope;
  }

  function setConfirmation(value: Confirmation | null) {
    if (!value) inputVersion.current += 1;
    currentConfirmation.current = value;
    setRenderedConfirmation(value);
  }

  async function deletionCredential() {
    if (!onlineManager.isOnline()) throw new Error(offline);
    if (!sameSessionScope()) throw new Error(changedSession);
    const { data, error } = await withRequestDeadline(() => client.auth.getSession(), reviewTimeout);
    if (error || !data.session || data.session.user.id !== user ||
        data.session.access_token !== session?.access_token || !sameSessionScope()) {
      throw new Error(changedSession);
    }
    return data.session.access_token;
  }

  const readPreview = (credential: string) => withRequestDeadline(
    (signal) => previewAccountDeletion(client, credential, signal), reviewTimeout);

  const review = useQuery({
    queryKey: reviewKey,
    queryFn: async (): Promise<DeletionReviewResult> => {
      const pauseUnreadable = Platform.OS !== 'web' && !!user &&
        await restoreDevicePlanPause(user).then(() => false, () => true);
      return { preview: await readPreview(await deletionCredential()), pauseUnreadable };
    },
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
    // The owner of a pause marker is fixed before dispatch, even if a new reader signs in.
    if (cleanupStarted.current || (!deletion.deviceCopiesRemoved && !sameSessionScope() && currentAuth.current.signedIn)) return;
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
          await withRequestDeadline(() => deletion.deviceCopiesRemoved
            ? finishDevicePlanRemoval(deletion.userId)
            : removeDevicePlans(deletion.userId, deletion.householdId, queries),
            'Saved plan cleanup could not be confirmed.', 10_000);
          plansCleared.current = true;
          deletion.report?.('deleted', Platform.OS === 'web' || Boolean(deletion.householdId));
          // Keep the receipt available through sign-out if local cleanup fails.
          if (deletion.receipt) void forgetDeletionReceipt(deletion.receipt).catch(() => {});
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
    mutationFn: async ({ review: reviewed, text, cleanup }: Confirmation) => {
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
      if (Platform.OS !== 'web' && !cleanupHouseholdId && cleanup !== 'unverified') {
        throw new UnverifiedDevicePlanCleanup('Mintea couldn’t check for older plans on this device. Try deleting again to recheck. If you continue without this check, older plan data may remain on this device after your account is deleted.');
      }
      const current = await readPreview(credential);
      if (!deletionScopeMatches(reviewed.preview, current)) throw new Error(changedReview);
      await deletionCredential();
      requireCurrentReview(reviewed);
      const deviceRemoval = Platform.OS !== 'web' && cleanup === 'before' && cleanupHouseholdId
        ? beginDevicePlanRemoval(queries, user, cleanupHouseholdId, async () => {
          await deletionCredential();
          requireCurrentReview(reviewed);
        }) : null;
      let confirmedDeleted = false;
      let dispatched = false;
      let reportDeletion: ReturnType<TrackDeletion> | undefined;
      try {
        if (deviceRemoval) {
          await deviceRemoval.cleared.catch(() => {
            requireCurrentReview(reviewed);
            throw new UnverifiedDevicePlanCleanup('Mintea couldn’t confirm removal of saved plans. Try again, or continue with account deletion. Saved copies may remain on this device.');
          });
          if (sameSessionScope()) setRemovedDeviceCopies(true);
          if (sameSessionScope() || !currentAuth.current.signedIn) reportDeletion = trackDeviceDeletion('preparing', true);
          const latest = await readPreview(await deletionCredential());
          if (!deletionScopeMatches(reviewed.preview, latest)) throw new Error(changedReview);
        } else if (householdId) {
          // Keep the legacy cleanup target if a retry has only an Auth identity left.
          await withRequestDeadline(() => rememberDevicePlanCleanup(user, householdId),
            'Could not save the cleanup details for this device.', 3_000).catch(() => {});
        }
        if (deviceRemoval) await deviceRemoval.prepareDispatch(() => requireCurrentReview(reviewed));
        await deletionCredential();
        requireCurrentReview(reviewed);

        const login = deletionReceiptLogin(session);
        const receipt = login ? await withRequestDeadline(
          (signal) => rememberDeletionReceipt(login,
            () => !signal.aborted && sameSessionScope() && active.current && isCurrentSession(),
            Platform.OS === 'web' ? undefined : { userId: user, householdId: cleanupHouseholdId }),
          'Could not save a deletion receipt.', 3_000,
        ).catch(() => null) : null;
        if (receipt) await deletionCredential();
        requireCurrentReview(reviewed);
        if (reportDeletion) reportDeletion('pending');
        else if (receipt || Platform.OS !== 'web') reportDeletion = trackDeviceDeletion('pending', removedDeviceCopies);
        const { reviewRevision } = reviewed.preview;
        dispatched = true;
        const result = await withRequestDeadline((signal) => deleteAccount(client, credential, reviewRevision, signal, receipt ?? undefined),
          'Mintea stopped waiting for account deletion. Check its status before retrying.', deletionDeadlineMs);
        if (result.deleted !== true) throw new Error('Deletion couldn’t be confirmed. Review the current status before retrying.');
        confirmedDeleted = true;
        reportDeletion?.('deleted');
        return { userId: user, householdId: cleanupHouseholdId, deviceCopiesRemoved: Boolean(deviceRemoval), receipt, report: reportDeletion };
      } catch (error) {
        reportDeletion?.(dispatched ? 'unconfirmed' : 'not-sent');
        throw error;
      } finally {
        // A delayed reply can arrive after the account changes or the client
        // times out. Only an acknowledged result proves the account was deleted.
        deviceRemoval?.release(confirmedDeleted ? true : dispatched ? 'unconfirmed' : false);
      }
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

  const busy = remove.isPending || finishing;
  const needsCleanupDecision = remove.error instanceof UnverifiedDevicePlanCleanup && remove.variables?.review === review.data;
  const retryCleanup: CleanupChoice = needsCleanupDecision && remove.variables?.cleanup === 'before' ? 'before' : 'after';
  const choice = remove.isPending ? remove.variables.cleanup
    : confirmation && confirmation.review === review.data ? confirmation.cleanup : retryCleanup;
  const optionalCleanup = needsCleanupDecision ? 'unverified' : 'before';
  const choiceLabel = needsCleanupDecision ? 'Continue without verifying device cleanup' : 'Remove device copies first';
  const deletionAction = choice === 'unverified' ? 'Delete without verifying device cleanup'
    : choice === 'before' ? 'Remove device copies and delete account'
    : needsCleanupDecision ? 'Retry deletion with cleanup check'
    : preview?.inProgress ? 'Resume deletion' : 'Delete permanently';
  const cleanupUnconfirmed = Platform.OS !== 'web' && !!user && hasUnconfirmedDeviceRemoval(user);
  const hasStatusAction = deviceDeletionStatus === 'unconfirmed' || cleanupUnconfirmed;
  const removalMessage = remove.isError ? deletionErrorMessage(remove.error, hasStatusAction) : null;
  const reviewOffline = !online && review.isError && review.error?.message === offline;
  const unverifiedStatus = cleanupUnconfirmed ? 'Device plan saving is still paused. Check deletion status again.'
    : 'Mintea couldn’t verify the result. Check deletion status again.';
  const statusMessage = hasStatusAction && !online ? offline : statusUnverified ? unverifiedStatus : null;

  function editConfirmation(text: string, cleanup: CleanupChoice, choiceChanged = false) {
    if (!active.current || !sameSessionScope() || submitting.current || checkingStatus.current || busy || !review.data ||
        !review.isSuccess || review.isFetching || inputVersion.current !== renderedInputVersion ||
        queries.getQueryData(reviewKey) !== review.data || (cleanup === 'unverified' && !needsCleanupDecision)) return;
    // Accept successive native keystrokes in one render. Changing the choice
    // retires all outstanding input events from the previous control.
    if (choiceChanged) inputVersion.current += 1;
    setConfirmation({ review: review.data, text, cleanup });
  }

  function confirmDeletion() {
    if (!active.current || !sameSessionScope() || submitting.current || checkingStatus.current || !confirmation || currentConfirmation.current !== confirmation ||
        confirmation.review !== review.data ||
        review.isFetching || !review.isSuccess || !canConfirmDeletion(preview, confirmationText, resumeOnly) ||
        confirmation.cleanup !== choice || (choice === 'unverified' && !needsCleanupDecision)) return;
    submitting.current = true;
    setConfirmation(null);
    remove.mutate(confirmation);
  }

  async function checkDeletionStatus() {
    if (!user || !active.current || !sameSessionScope() || busy || submitting.current || checkingStatus.current || review.isFetching) return;
    checkingStatus.current = true;
    setStatusPending(true);
    const generation = getUnconfirmedDeviceRemovalGeneration(user);
    const previous = review.data;
    const before = queries.getQueryState<DeletionReviewResult>(reviewKey);
    const stillCurrent = (state: typeof before) => sameSessionScope() && active.current && !submitting.current &&
      queries.getQueryState(reviewKey) === state;
    const reportFailure = (error?: unknown) => {
      const disconnected = !onlineManager.isOnline() || (error instanceof Error && error.message === offline);
      setStatusUnverified(!disconnected);
    };
    setConfirmation(null);
    setStatusUnverified(false);
    try {
      const login = deletionReceiptLogin(session);
      const readSaved = () => withRequestDeadline(() => readDeletionReceiptDetails(login), reviewTimeout, 3_000).catch(() => null);
      const saved = login ? await readSaved() : null;
      if (!stillCurrent(before)) return;
      if (saved && (!saved.plans || saved.plans.userId === user)) {
        const receipt = saved.token;
        const verified = await withRequestDeadline((signal) => checkDeletionReceipt(receipt, signal), reviewTimeout).catch(() => false);
        if (!stillCurrent(before)) return;
        if (verified) {
          const householdId = saved.plans?.householdId ?? await devicePlanHousehold(user) ?? (Platform.OS === 'web'
            ? undefined : await readDevicePlanCleanup(user).catch(() => undefined));
          const current = await readSaved();
          if (current?.token !== receipt || current.plans?.userId !== saved.plans?.userId ||
              current.plans?.householdId !== saved.plans?.householdId || !stillCurrent(before)) return;
          const report = trackDeviceDeletion('deleted', removedDeviceCopies);
          // An uncertain dispatch left a pause, even if it removed the files
          // first. Re-run owner cleanup to mark it complete and clear the pause.
          const deletion = { userId: user, householdId, deviceCopiesRemoved: false, receipt, report };
          setCompleted(deletion);
          await finish(deletion);
          return;
        }
      }
      if (generation) {
        const recoveryCurrent = () => stillCurrent(before) && getUnconfirmedDeviceRemovalGeneration(user) === generation;
        const credential = await deletionCredential();
        if (!recoveryCurrent()) return;
        const recovery = await withRequestDeadline((signal) => recoverDevicePlanSaving(client, credential, signal), reviewTimeout);
        await deletionCredential();
        if (!recoveryCurrent()) return;
        if (!recovery || !isDeletionStatus(recovery.preview) ||
            recovery.canResumeDevicePlanSaving !== !recovery.preview.inProgress) {
          reportFailure();
          return;
        }
        queries.setQueryData<DeletionReviewResult>(reviewKey, { preview: recovery.preview, pauseUnreadable: false });
        if (!recovery.canResumeDevicePlanSaving) return;
      } else {
        await review.refetch();
      }
      const state = queries.getQueryState<DeletionReviewResult>(reviewKey);
      if (!stillCurrent(state) || state?.fetchStatus !== 'idle') return;
      // A refetch can resolve with an error result without throwing.
      if (state.status !== 'success' || state.isInvalidated || !state.data || state.data === previous ||
          state.data.pauseUnreadable || !isDeletionStatus(state.data.preview)) {
        reportFailure(state.error);
        return;
      }
      if (state.data.preview.inProgress) return;
      if (generation) {
        await clearUnconfirmedDeviceRemoval(user, generation, () => stillCurrent(state));
        if (!stillCurrent(state) || hasUnconfirmedDeviceRemoval(user)) return;
      }
      remove.reset();
      clearDeviceDeletion();
    } catch (error) {
      if (sameSessionScope() && active.current) reportFailure(error);
    } finally {
      checkingStatus.current = false;
      if (sameSessionScope()) setStatusPending(false);
    }
  }

  function refreshReview() {
    setConfirmation(null);
    remove.reset();
    void review.refetch();
  }

  function openReviewDestination(destination: Href, opener?: View | null) {
    if (!active.current || !sameSessionScope() || submitting.current) return;
    active.current = false;
    if (destination === devicePlans) {
      refreshAfterPlan.current = true;
      setRemovedDeviceCopies(false);
      clearDeviceDeletion();
    }
    setConfirmation(null);
    if (opener === undefined) router.push(destination);
    else openRouteModal(destination, opener, () => titleRef.current);
  }

  const title = completed ? 'Account deleted' : preview?.inProgress ? 'Finish deleting your account' : 'Review account deletion';
  const deletionHelp = <Button ref={deletionHelpOpener} label="Get help with deletion" variant="secondary"
    onPress={() => openReviewDestination('/delete-account', deletionHelpOpener.current)} />;

  return (
    <Screen standalone>
      <ModalHeader title={title} titleRef={titleRef} closeDisabled={busy} onClose={() => { if (!busy) dismiss(); }} />
      <ScrollView contentContainerClassName="gap-3 px-[16px] py-5 sm:p-7" keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        <Card className="gap-4 px-[16px] py-5 sm:p-5">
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
              {removedDeviceCopies ? (
                <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                  {deviceCopiesRemoved}
                </Text>
              ) : null}
              {deviceDeletionStatus === 'not-sent' ? (
                <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                  No account deletion request was sent.
                </Text>
              ) : null}
              {hasStatusAction ? (
                <View className="gap-2">
                  <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    {preview?.inProgress ? 'Account deletion is in progress.' : unconfirmedDeletion}
                    {cleanupUnconfirmed ? ' Device plan saving is paused. If deletion hasn’t started, checking status stops earlier requests and lets you save again.' : ''}
                  </Text>
                  <Button label="Check deletion status" variant="secondary" disabled={busy || statusPending || review.isFetching}
                    onPress={() => { void checkDeletionStatus(); }} />
                </View>
              ) : null}
              {statusMessage ? <ErrorNotice message={statusMessage} /> : null}
              {review.data?.pauseUnreadable && !review.isFetching ? (
                <ErrorNotice message="Couldn’t check device plan saving. Unlock your device and try again." onRetry={refreshReview} />
              ) : null}
              {removalMessage && removalMessage !== statusMessage && (!online || removalMessage !== offline)
                ? <ErrorNotice message={removalMessage} /> : null}
              {review.isFetching ? (
                <Text className="text-sm text-ink-600 dark:text-ink-300">Checking your deletion status and bank connections…</Text>
              ) : review.isError || !preview ? (
                <>
                  {hasStatusAction ? null : <ErrorNotice message={reviewOffline ? offline : 'Couldn’t check your deletion details.'}
                    onRetry={refreshReview} />}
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
                    onPress={() => openReviewDestination(syncedGoals)} /> : null}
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
                      ? 'Mintea will delete your sign-in and remove your private accounts and records from its active systems. Other members keep their accounts and shared household history.'
                      : 'Mintea will delete your sign-in and remove your household from its active systems. This includes transactions, properties, goals, bills, reports and settings.'}
                  </Text>
                  {preview.outcome === 'left-household' ? (
                    <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                      Bills based on your payments or card statements will be removed with those records. Other members’ manually entered bills linked to your accounts will move to Bills → Manage → Hidden.
                    </Text>
                  ) : null}
                  <Text className="text-sm font-semibold leading-5 text-ink-900 dark:text-ink-50">
                    This review covers {preview.ownedAccounts} {preview.ownedAccounts === 1 ? 'account' : 'accounts'} and {preview.connections} bank {preview.connections === 1 ? 'connection' : 'connections'}.
                  </Text>
                  {preview.ownedAccounts > 0 ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                    This total can include removed or merged accounts that no longer appear in Accounts.
                  </Text> : null}
                  <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    Mintea disconnects Plaid and deletes any saved SimpleFIN credential. If you used SimpleFIN, revoke access there separately.
                  </Text>
                  <View className="gap-1">
                    <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                      Mintea may keep limited records such as your email address on a past Family invitation and billing references. Copies can also remain in logs, backups, provider systems and files you downloaded or shared.
                    </Text>
                    <Button ref={retentionOpener} label="What records can remain?" variant="ghost" disabled={busy} className="self-start"
                      onPress={() => openReviewDestination({ pathname: '/privacy', params: { topic: 'retention' } }, retentionOpener.current)} />
                  </View>
                  {process.env.EXPO_PUBLIC_MINTEA_CONNECT === 'true' ? (
                    <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                      If you pay for Connect, deletion ends household access. Mintea requests cancellation for web purchases. Cancel App Store or Google Play subscriptions in the original store to stop future charges.
                    </Text>
                  ) : null}
                  <Text className="text-sm leading-5 text-negative dark:text-red-300">This can’t be undone.</Text>
                  {!preview.inProgress && !resumeOnly ? <>
                    {preview.ownedAccounts > 0 || preview.connections > 0 ? (
                      <View className="gap-1">
                        <Text className="text-sm text-ink-600 dark:text-ink-300">Review your current accounts and bank connections, then return here to confirm.</Text>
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
                          Review your local goals and cash flow scenarios before deleting your account.
                        </Text>
                        <Button label="Open device plans" variant="ghost" disabled={busy} className="self-start"
                          onPress={() => openReviewDestination(devicePlans)} />
                      </View>
                    ) : null}
                  </> : null}
                  {Platform.OS !== 'web' ? (
                    <View className="gap-1 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
                      <View className="min-h-[48px] flex-row items-center gap-3">
                        <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">{choiceLabel}</Text>
                        <Switch accessibilityLabel={choiceLabel} value={choice === optionalCleanup}
                          disabled={busy || review.isFetching}
                          onValueChange={(selected) => editConfirmation('', selected ? optionalCleanup : retryCleanup, true)} />
                      </View>
                      <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                        {choice === 'unverified' ? 'Older plan data may stay on this device after deletion.'
                          : choice === 'before' ? 'Saved copies of local goals and cash flow scenarios will be removed even if account deletion fails.'
                          : 'Mintea removes local plans after confirming deletion. If the response is lost, copies may remain on this device.'}
                      </Text>
                    </View>
                  ) : null}
                  <Field label="Type DELETE to confirm" autoCapitalize="characters" autoCorrect={false}
                    autoComplete="off" value={confirmationText} editable={!busy} onChangeText={(text) => editConfirmation(text, choice)} />
                </>
              )}
              <View className="flex-row flex-wrap justify-end gap-2">
                <Button label="Cancel" variant="secondary" disabled={busy} onPress={dismiss} />
                {!review.isError && canConfirmDeletion(preview, 'DELETE', resumeOnly) ? (
                  <Button label={deletionAction} variant="danger" className="!px-[12px] sm:!px-5" loading={busy}
                    disabled={busy || statusPending || review.isFetching || !canConfirmDeletion(preview, confirmationText, resumeOnly)}
                    onPress={confirmDeletion} />
                ) : null}
              </View>
            </>
          )}
        </Card>
      </ScrollView>
    </Screen>
  );
}
