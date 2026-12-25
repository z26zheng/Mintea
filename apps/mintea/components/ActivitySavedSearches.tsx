import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ACTIVITY_SAVED_SEARCH_LIMIT, fetchActivitySavedSearches, openActivitySavedSearch, removeActivitySavedSearch, saveActivitySavedSearch,
  type ActivitySearchSettings, type MinteaClient, type SavedActivitySearch,
} from '@mintea/core';

import { Button, ErrorNotice, Field, IconButton, Skeleton } from './ui';
import { LedgerActionDialog } from './LedgerActionDialog';
import { usePickerReturnFocus } from './PickerModal';

type Panel = { kind: 'list' }
  | { kind: 'new' }
  | { kind: 'manage' | 'rename' | 'replace' | 'remove'; search: SavedActivitySearch };
type Action = { kind: 'open'; search: SavedActivitySearch }
  | { kind: 'remove'; search: SavedActivitySearch }
  | { kind: 'save'; name: string; settings: ActivitySearchSettings | null; search?: SavedActivitySearch };

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';

export function ActivitySavedSearches({
  client, householdId, userId, visible, offline, trigger, draft, activeId, summarize, onOpen, onChange, onClose,
}: {
  client: MinteaClient;
  householdId: string;
  userId: string;
  visible: boolean;
  offline: boolean;
  trigger: RefObject<View | null>;
  draft: ActivitySearchSettings | null;
  activeId?: string;
  summarize: (settings: ActivitySearchSettings) => string;
  onOpen: (search: SavedActivitySearch, settings: ActivitySearchSettings) => void;
  onChange: (id: string, next: SavedActivitySearch | null) => void;
  onClose: () => void;
}) {
  const [panel, setPanel] = useState<Panel>({ kind: 'list' });
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pending = useRef(false);
  const visibleRef = useRef(false);
  const heading = useRef<Text>(null);
  const safeAction = useRef<View>(null);
  const status = useRef<Text>(null);
  useLayoutEffect(() => {
    // A hidden scene can render while its saved-search request is in flight.
    visibleRef.current = visible;
    return () => { visibleRef.current = false; };
  }, [visible]);
  useEffect(() => {
    if (!visible) {
      setPanel({ kind: 'list' });
      setName('');
      setNotice(null);
      setError(null);
    }
  }, [visible]);
  useEffect(() => {
    if (!visible || Platform.OS !== 'web') return;
    const frame = requestAnimationFrame(() => {
      if (notice) status.current?.focus();
      else if (panel.kind !== 'new' && panel.kind !== 'rename') (safeAction.current ?? heading.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, panel.kind, notice]);
  const dismissed = usePickerReturnFocus(visible, trigger);
  const cache = useQueryClient();
  const queryKey = ['activity-saved-searches', userId, householdId] as const;
  const searches = useQuery({
    queryKey,
    enabled: visible && !offline,
    queryFn: ({ signal }) => fetchActivitySavedSearches(client, householdId, signal),
    retry: false,
    gcTime: 0,
  });
  const mutation = useMutation({
    networkMode: 'always',
    gcTime: 0,
    meta: { shareChanges: false },
    mutationFn: async (action: Action) => {
      if (action.kind === 'open') return { kind: 'opened' as const, search: action.search,
        settings: await openActivitySavedSearch(client, householdId, action.search) };
      if (action.kind === 'remove') {
        await removeActivitySavedSearch(client, householdId, action.search);
        return { kind: 'removed' as const, id: action.search.id };
      }
      const revision = await saveActivitySavedSearch(client, householdId, action.name, action.settings, action.search);
      return { kind: 'saved' as const, revision, action };
    },
    onSuccess: async (result) => {
      if (result.kind === 'opened') {
        if (visibleRef.current) {
          onOpen(result.search, result.settings);
          onClose();
        }
        return;
      }
      if (result.kind === 'removed') onChange(result.id, null);
      else if (result.action.search) {
        const { search, name: savedName, settings } = result.action;
        onChange(search.id, { ...search, name: savedName, revision: result.revision, settings: settings ?? search.settings });
      }
      setPanel({ kind: 'list' });
      setName('');
      setNotice(result.kind === 'removed' ? 'Saved search removed.' : result.action.search ? 'Saved search updated.' : 'Search saved.');
      await cache.invalidateQueries({ queryKey });
    },
    onError: async (caught, action) => {
      if (visibleRef.current) {
        setError(caught.message);
        if ((caught as Error & { code?: string }).code === '40001' &&
          (action.kind === 'remove' || (action.kind === 'save' && action.search))) {
          setPanel({ kind: 'list' });
          setName('');
        }
      }
      await cache.invalidateQueries({ queryKey });
    },
    onSettled: () => { pending.current = false; },
  });
  const busy = mutation.isPending;
  const unavailable = offline || searches.isPaused;
  const locked = unavailable || busy;

  function submit(action: Action) {
    if (locked || pending.current) return;
    pending.current = true;
    setError(null);
    setNotice(null);
    mutation.mutate(action);
  }

  function back() {
    if (pending.current) return;
    setError(null);
    setNotice(null);
    setPanel(panel.kind === 'list' || panel.kind === 'new' || panel.kind === 'manage'
      ? { kind: 'list' } : { kind: 'manage', search: panel.search });
  }

  const title = panel.kind === 'list' ? 'Saved searches'
    : panel.kind === 'new' ? 'Save current search'
      : panel.kind === 'manage' ? 'Manage saved search'
        : panel.kind === 'rename' ? 'Rename saved search'
          : panel.kind === 'replace' ? 'Replace saved filters?' : 'Remove saved search?';
  const canSave = !locked && name.trim().length > 0 && (panel.kind === 'rename' || draft !== null);
  const startNew = () => {
    setError(null);
    setNotice(null);
    setName('');
    setPanel({ kind: 'new' });
  };

  return (
    <LedgerActionDialog title={title} titleRef={heading} visible={visible} onDismiss={dismissed}
      onClose={() => { if (!pending.current) onClose(); }}>
      {unavailable ? <ErrorNotice message="Reconnect to manage your saved searches." /> : null}
      {error ? <ErrorNotice message={error} /> : null}
      {notice ? <Text ref={status} tabIndex={-1} accessibilityLiveRegion="polite" className={detail}>{notice}</Text> : null}
      {panel.kind === 'list' ? (
        <>
          {!unavailable && searches.isPending ? <Skeleton className="h-24" rounded="2xl" /> : null}
          {!unavailable && searches.isError ? <ErrorNotice message="Could not load your saved searches."
            onRetry={() => { void searches.refetch(); }} /> : null}
          {!unavailable && searches.isSuccess ? (
            <>
              {searches.data.length ? searches.data.map((search) => (
                <View key={search.id} className="flex-row items-center gap-2 border-b border-ink-100 py-1 dark:border-ink-800">
                  <Pressable accessibilityRole="button"
                    accessibilityLabel={`Open ${search.name}${search.settings ? '' : ', filter unavailable'}`}
                    accessibilityState={{ disabled: locked || !search.settings, selected: activeId === search.id }}
                    aria-current={activeId === search.id ? 'true' : undefined}
                    disabled={locked || !search.settings}
                    onPress={() => submit({ kind: 'open', search })}
                    className={`min-h-11 min-w-0 flex-1 justify-center rounded-lg px-2 py-1.5 ${focus} ${activeId === search.id
                      ? 'bg-mint-50 dark:bg-mint-950' : 'hover:bg-ink-50 dark:hover:bg-ink-800'}`}>
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{search.name}</Text>
                    <Text numberOfLines={2} className={detail}>{search.settings ? summarize(search.settings) : 'A filter is unavailable. Replace the saved filters to reopen it.'}</Text>
                  </Pressable>
                  <IconButton name="ellipsis-horizontal" label={`Manage ${search.name}`} disabled={locked}
                    onPress={() => { setError(null); setNotice(null); setPanel({ kind: 'manage', search }); }} />
                </View>
              )) : <Text className={detail}>Save your current filters to return to this search. Saved searches are private to your account.</Text>}
              {searches.data.length >= ACTIVITY_SAVED_SEARCH_LIMIT ? (
                <Text className={detail}>You have 20 saved searches. Remove one to save another.</Text>
              ) : draft ? (
                <Button label="Save current search" disabled={locked} onPress={startNew} className="self-start" />
              ) : <Text className={detail}>Use up to 50 selections per filter and a valid amount and date range to save this search.</Text>}
            </>
          ) : null}
        </>
      ) : panel.kind === 'manage' ? (
        <>
          <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">{panel.search.name}</Text>
          <Button label="Rename" variant="secondary" disabled={locked} onPress={() => {
            setName(panel.search.name);
            setPanel({ kind: 'rename', search: panel.search });
          }} />
          <Button label="Replace with current filters" variant="secondary" disabled={locked || !draft}
            onPress={() => setPanel({ kind: 'replace', search: panel.search })} />
          <Button label="Remove saved search" variant="secondary" disabled={locked}
            onPress={() => setPanel({ kind: 'remove', search: panel.search })} />
          <Button ref={safeAction} label="Back to saved searches" variant="ghost" disabled={busy} onPress={back} />
        </>
      ) : panel.kind === 'new' || panel.kind === 'rename' ? (
        <>
          {panel.kind === 'new' && draft ? <Text className={detail}>{summarize(draft)}</Text> : null}
          <Field autoFocus label="Search name" value={name} maxLength={60} editable={!locked}
            onChangeText={(next) => { setName(next); setError(null); }} submitBehavior="submit"
            onSubmitEditing={() => {
              if (canSave) submit({ kind: 'save', name: name.trim(), settings: panel.kind === 'new' ? draft : null,
                search: panel.kind === 'rename' ? panel.search : undefined });
            }} />
          <View className="flex-row flex-wrap gap-2">
            <Button label="Cancel" variant="secondary" disabled={busy} onPress={back} />
            <Button label={panel.kind === 'new' ? 'Save search' : 'Save name'} disabled={!canSave} loading={busy}
              onPress={() => submit({ kind: 'save', name: name.trim(), settings: panel.kind === 'new' ? draft : null,
                search: panel.kind === 'rename' ? panel.search : undefined })} />
          </View>
        </>
      ) : (
        <>
          <Text className={detail}>{panel.kind === 'replace' && draft
            ? `Replace “${panel.search.name}” with these filters. ${summarize(draft)}`
            : `Remove “${panel.search.name}” from saved searches?`}</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button ref={safeAction} label="Cancel" variant="secondary" disabled={busy} onPress={back} />
            {panel.kind === 'replace' ? <Button label="Replace filters" disabled={locked || !draft} loading={busy}
              onPress={() => { if (draft) submit({ kind: 'save', name: panel.search.name, settings: draft, search: panel.search }); }} />
              : <Button label="Remove" variant="danger" disabled={locked} loading={busy}
                onPress={() => submit({ kind: 'remove', search: panel.search })} />}
          </View>
        </>
      )}
    </LedgerActionDialog>
  );
}
