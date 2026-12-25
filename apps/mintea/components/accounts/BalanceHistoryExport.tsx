import { useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { balanceHistoryCsv, fetchAccountBalanceHistory, fetchProfile, type AccountRow, type BalanceSnapshot } from '@mintea/core';

import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useAuth } from '../../lib/auth';
import { useDeviceLock } from '../../lib/deviceLock';
import { deviceLockCoversSession } from '../../lib/deviceLockState';
import { FileVerificationTimeout, watchBrowserFileHandoff } from '../../lib/fileHandoff';
import { canSaveFiles, saveTextFile } from '../../lib/saveFile';
import { Button, ErrorNotice } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const refreshRequired = 'Could not verify the complete balance history. Refresh it before exporting again.';

function isForeground() {
  return Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible'
    : AppState.currentState === 'active';
}

export function BalanceHistoryExport({ account, viewerId, snapshots, verified, refresh }: {
  account: AccountRow;
  viewerId: string;
  snapshots: readonly BalanceSnapshot[];
  verified: boolean;
  refresh: () => void;
}) {
  const { client, session, queryViewer, sessionScope, mfaStatus, isCurrentSession } = useAuth();
  const { monitor, revision, status } = useAccountAccess() ?? {};
  const device = useDeviceLock();
  const navigation = useNavigation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);
  const pending = useRef<{ controller: AbortController; handedOff: boolean }>(null);
  const available = verified && status === 'ready' && mfaStatus === 'ready' && queryViewer === viewerId &&
    session?.user.id === viewerId && isCurrentSession() && !account.deleted_at && !account.merged_into_account_id &&
    (account.owner_user_id === viewerId || account.visibility === 'family') &&
    (!device || !deviceLockCoversSession(device, viewerId));

  useLayoutEffect(() => {
    mounted.current = true;
    if (!pending.current) setSaving(false);
    return () => {
      mounted.current = false;
      if (pending.current && !pending.current.handedOff) pending.current.controller.abort();
    };
  }, [account.id, account.household_id, account.updated_at, available, sessionScope, revision, navigation, viewerId]);

  async function download() {
    if (pending.current || !available || !monitor || !snapshots.length) return;
    const controller = new AbortController();
    let retired = false;
    const accessIsCurrent = () => {
      const current = monitor.getSnapshot();
      return current.status === 'ready' && current.revision === revision;
    };
    const resumeGeneration = device?.getSnapshot().nativeResumeGeneration;
    const isCurrent = () => {
      const lock = device?.getSnapshot();
      retired ||= controller.signal.aborted || !mounted.current || !isForeground() || !navigation.isFocused() ||
        !isCurrentSession() || !accessIsCurrent() || Boolean(lock &&
          (lock.nativeResumeGeneration !== resumeGeneration || deviceLockCoversSession(lock, viewerId)));
      return !retired;
    };
    if (!isCurrent()) return;

    const operation = { controller, handedOff: false };
    pending.current = operation;
    setSaving(true);
    setError('');
    setNotice('');
    const retire = () => controller.abort();
    const removeBlur = navigation.addListener('blur', retire);
    const removeAccess = monitor.subscribe(() => { if (!accessIsCurrent()) retire(); });
    const native = Platform.OS !== 'web' ? AppState.addEventListener('change', (state) => {
      if (state !== 'active') retire();
    }) : undefined;
    const removeBrowser = Platform.OS === 'web' ? watchBrowserFileHandoff(controller) : undefined;
    const stopWatching = () => {
      removeBlur();
      removeAccess();
      native?.remove();
      removeBrowser?.();
    };
    try {
      const csv = balanceHistoryCsv(snapshots, account.is_asset);
      const started = await saveTextFile('mintea-balance-history.csv', csv, 'text/csv', isCurrent, async (signal) => {
        if (signal.aborted || !isCurrent()) return;
        const profile = await fetchProfile(client, signal).catch(() => null);
        if (signal.aborted || !isCurrent()) return;
        if (profile?.id !== viewerId || profile.household_id !== account.household_id) throw new Error(refreshRequired);
        const latest = await fetchAccountBalanceHistory(client, account, signal).catch(() => null);
        if (signal.aborted || !isCurrent()) return;
        if (!latest || balanceHistoryCsv(latest, account.is_asset) !== csv) throw new Error(refreshRequired);
      }, {
        signal: controller.signal, timeoutMs: 30_000, onHandoff() {
          operation.handedOff = true;
          stopWatching();
        },
      });
      if (started && isCurrent()) setNotice(Platform.OS === 'web' ? 'Balance history download started.' : 'Share sheet closed.');
      if (!started && mounted.current) setNotice('Balance history export canceled.');
    } catch (problem) {
      if (isCurrent()) {
        const message = problem instanceof FileVerificationTimeout || (problem instanceof Error && problem.message === refreshRequired)
          ? problem.message : 'Could not prepare the balance history CSV. Try again.';
        setError(message);
      } else if (mounted.current) setNotice('Balance history export canceled.');
    } finally {
      if (!operation.handedOff) {
        stopWatching();
        controller.abort();
      }
      pending.current = null;
      if (mounted.current) setSaving(false);
    }
  }

  if (!canSaveFiles || !snapshots.length) return null;
  return (
    <View className="items-start gap-2">
      <Button label="Export balance history CSV" variant="secondary" onPress={() => void download()} loading={saving} disabled={!available} />
      <Text className={detail}>Includes all recorded dates for this account.</Text>
      {snapshots.some(({ currency }) => currency == null) ? <Text className={detail}>Blank currencies are unverified.</Text> : null}
      {notice ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{notice}</Text> : null}
      {error ? <ErrorNotice message={error} onRetry={error === refreshRequired
        ? () => { setError(''); refresh(); } : () => void download()} /> : null}
    </View>
  );
}
