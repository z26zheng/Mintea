import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View, type TextInput } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deleteReportView,
  fetchSavedReports,
  saveReportView,
  type MinteaClient,
  type ReportView,
  type SavedReport,
} from '@mintea/core';

import { Button, ErrorNotice, Field, IconButton, SegmentedControl, Skeleton } from '../ui';
import { FamilyReports, useFamilyReportDraft } from './FamilyReports';
import { ReportDialog, reportPeriodLabel, type ReportOptions } from './ReportControls';
import { focusReportControl } from './reportFocus';
import { ReportList } from './ReportList';

export function SavedReports({
  client, scope, view, openedVersion, setOpenedVersion, open, close, familyAccounts, categories, tags, openFamily, canSave = true,
}: {
  client: MinteaClient;
  scope: { userId: string; householdId: string };
  view: ReportView;
  openedVersion: Pick<SavedReport, 'id' | 'updatedAt'> | null;
  setOpenedVersion: (report: Pick<SavedReport, 'id' | 'updatedAt'> | null) => void;
  open: (report: SavedReport) => void;
  familyAccounts: ReportOptions['accountIds'];
  categories: ReportOptions['categoryIds'];
  tags: ReportOptions['tagIds'];
  openFamily: (id: string) => void;
  close: () => void;
  canSave?: boolean;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['reports', 'saved', scope.userId, scope.householdId] as const;
  const reports = useQuery({ queryKey, queryFn: ({ signal }) => fetchSavedReports(client, scope.householdId, signal), retry: false });
  const [name, setName] = useState('');
  const [reviewedView] = useState(view);
  const sameView = JSON.stringify(reviewedView) === JSON.stringify(view);
  const canSaveReview = canSave && sameView;
  const [removing, setRemoving] = useState<SavedReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [section, setSection] = useState<'personal' | 'family'>('personal');
  const familyDraft = useFamilyReportDraft(client, scope);
  const activeMutation = useRef(false);
  const familyBack = useRef<(() => boolean) | null>(null);
  const nameInput = useRef<TextInput>(null);
  const cancelRemoval = useRef<View>(null);
  const removeActions = useRef(new Map<string, View>());
  const status = useRef<Text>(null);
  useEffect(() => {
    if (section !== 'personal') return;
    if (removing) return focusReportControl(cancelRemoval);
    if (notice) return focusReportControl(status);
  }, [notice, removing, section]);
  const active = reports.data?.find((report) => report.id === openedVersion?.id);
  const outdated = active && active.updatedAt !== openedVersion?.updatedAt;
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const save = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: ({ existing, title }: { existing?: SavedReport; title: string }) => saveReportView(client, scope, title, reviewedView, existing),
    onSuccess: async (_, { existing }) => {
      await refresh();
      if (existing) {
        const updated = queryClient.getQueryData<SavedReport[]>(queryKey)?.find((report) => report.id === existing.id);
        if (updated) setOpenedVersion({ id: updated.id, updatedAt: updated.updatedAt });
      }
      setName('');
      setNotice(existing ? 'Saved report updated.' : 'Report saved.');
    },
    onError: (caught) => setError(caught.message),
    onSettled: () => { activeMutation.current = false; },
  });
  const remove = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: (report: SavedReport) => deleteReportView(client, scope.householdId, report),
    onSuccess: async (_, removed) => {
      await refresh();
      if (openedVersion?.id === removed.id) setOpenedVersion(null);
      setRemoving(null);
      setNotice('Saved report removed.');
    },
    onError: (caught) => setError(caught.message),
    onSettled: () => { activeMutation.current = false; },
  });
  const busy = save.isPending || remove.isPending;

  function keepReport() {
    const action = removing && removeActions.current.get(removing.id);
    setError(null);
    setRemoving(null);
    if (action) focusReportControl({ current: action });
  }

  function goBack() {
    if (section === 'family' && familyBack.current?.()) return;
    if (section === 'personal' && removing) keepReport();
    else close();
  }

  function submit(existing?: SavedReport) {
    if (busy || activeMutation.current || !canSaveReview) return;
    setError(null);
    setNotice(null);
    if (!existing && !name.trim()) {
      setError('Enter a name for this report.');
      nameInput.current?.focus();
      return;
    }
    activeMutation.current = true;
    save.mutate({ existing, title: existing?.name ?? name });
  }

  return (
    <ReportDialog title="Saved reports" close={close} back={goBack} busy={busy || familyDraft.busy}>
      <SegmentedControl options={[{ value: 'personal', label: 'Personal' }, { value: 'family', label: 'Family' }]}
        value={section} onChange={(next) => {
          if (section !== next) { setRemoving(null); setNotice(null); setError(null); setSection(next); }
        }} disabled={busy || familyDraft.busy} />
      {section === 'family' ? <FamilyReports client={client} scope={scope} view={reviewedView} accounts={familyAccounts} canPublish={canSaveReview}
        categories={categories} tags={tags} open={openFamily} draft={familyDraft} back={familyBack} /> : <>
      <Text className="text-sm leading-5 text-ink-500 dark:text-ink-400">
        Save the dates and filters for a view you want to revisit. Your saved reports are private to your account.
      </Text>
      {reports.isPaused ? <ErrorNotice message="Connect to load saved reports." />
        : reports.isPending ? <Skeleton className="h-28" rounded="2xl" /> : null}
      {reports.isError ? (
        <ErrorNotice message="Saved reports are unavailable. You can keep using report filters." onRetry={() => { void reports.refetch(); }} />
      ) : null}
      {reports.isSuccess ? (
        <>
          <ReportList items={reports.data}>{(report) => (
            <View key={report.id} className="gap-2 border-b border-ink-100 py-2 dark:border-ink-800">
              <View className="flex-row items-center gap-3">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${report.name}`}
                  disabled={!report.view || busy}
                  onPress={() => open(report)}
                  className="min-h-11 min-w-0 flex-1 justify-center rounded-lg px-1 hover:bg-ink-50 dark:hover:bg-ink-800"
                >
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{report.name}</Text>
                  <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                    {report.view ? `${report.view.analysis === 'business' ? 'Business & rental · ' : ''}${reportPeriodLabel(report.view.period)} · ${report.view.currency}` : 'Saved settings unavailable'}
                  </Text>
                </Pressable>
                <IconButton
                  ref={(node) => { if (node) removeActions.current.set(report.id, node); else removeActions.current.delete(report.id); }}
                  name="trash-outline" label={`Remove ${report.name}`} onPress={() => { setError(null); setNotice(null); setRemoving(report); }}
                  disabled={busy}
                />
              </View>
              {removing?.id === report.id ? (
                <View className="gap-2 rounded-xl bg-ink-50 p-2.5 dark:bg-ink-800">
                  <Text className="text-sm text-ink-700 dark:text-ink-200">Remove this saved view?</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Remove view" variant="danger" loading={remove.isPending} disabled={busy} onPress={() => {
                      if (activeMutation.current) return;
                      activeMutation.current = true;
                      remove.mutate(report);
                    }} />
                    <Button ref={cancelRemoval} label="Cancel" variant="ghost" disabled={busy} onPress={keepReport} />
                  </View>
                </View>
              ) : null}
            </View>
          )}</ReportList>
          {canSaveReview ? (
            <>
              <Field
                ref={nameInput}
                label="Name for the current view"
                accessibilityLabel="Saved report name"
                placeholder={view.analysis === 'business' ? 'For example, Rental income' : 'For example, Household spending'}
                value={name}
                maxLength={60}
                editable={!busy}
                onChangeText={(value) => { setName(value); setError(null); }}
                onSubmitEditing={() => submit()}
              />
              <View className="flex-row flex-wrap gap-2">
                <Button label="Save current view" onPress={() => submit()} loading={save.isPending} disabled={remove.isPending} />
                {active && !outdated ? <Button label="Update opened view" variant="secondary" onPress={() => submit(active)} disabled={busy} /> : null}
              </View>
            </>
          ) : <Text className="text-sm text-ink-600 dark:text-ink-300">{sameView
            ? 'Verify the current report before saving its settings.' : 'The report settings changed. Reopen Saved reports to review them.'}</Text>}
          {outdated ? (
            <Text className="text-sm text-ink-600 dark:text-ink-300">This saved view changed on another device. Open it again before updating it.</Text>
          ) : null}
        </>
      ) : null}
      {notice ? <Text ref={status} tabIndex={-1} accessibilityLiveRegion="polite" className="text-sm text-mint-700 dark:text-mint-300">{notice}</Text> : null}
      {error ? <Text accessibilityLiveRegion="polite" className="text-sm text-negative dark:text-red-400">{error}</Text> : null}
      </>}
    </ReportDialog>
  );
}
