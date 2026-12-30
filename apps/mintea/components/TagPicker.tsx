import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createTag,
  describeTagNameProblem,
  normalizeTagName,
  profileQuery,
  tagColor,
  tagsQuery,
  validateTagName,
  type TagRow,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { RequestDeadlineError, withRequestDeadline } from '../lib/requestDeadline';
import { useTheme } from '../lib/theme';
import { PickerModal, usePickerReturnFocus } from './PickerModal';

type TagCreation = {
  visit: object;
  householdId: string;
  name: string;
  isCurrentReader: () => boolean;
  attach: (tag: TagRow) => void;
};

const unconfirmed = 'Couldn’t confirm the new tag. Search for it before trying again.';

/**
 * Chooses which tags a transaction carries, and creates new ones inline.
 *
 * Creating from here matters: tagging is a cleanup activity, and forcing a
 * detour to Settings to define a tag before using it is what makes tagging
 * features go unused.
 */
export function TagPicker({
  visible,
  selected,
  onChange,
  onClose,
  draftTags,
  onStageTag,
}: {
  visible: boolean;
  selected: string[];
  onChange: (next: string[]) => void;
  onClose: () => void;
  draftTags?: TagRow[];
  onStageTag?: (name: string) => string;
}) {
  const { client, queryViewer, sessionScope, isCurrentSession } = useAuth();
  const restoreFocus = usePickerReturnFocus(visible);
  const queryClient = useQueryClient();
  const { colors } = useTheme();

  const tags = useQuery({ ...tagsQuery(client), enabled: visible });
  const profile = useQuery({ ...profileQuery(client), enabled: visible && !onStageTag });

  const [search, setSearch] = useState('');
  const searchInput = useRef<TextInput>(null);
  const [error, setError] = useState<string | null>(null);
  const visit = useRef<object | null>(null);
  const inFlight = useRef(false);
  const householdId = profile.isSuccess && !profile.isPaused && !profile.isPlaceholderData && profile.data.id === queryViewer
    ? profile.data.household_id : undefined;
  useLayoutEffect(() => {
    if (!visible) return;
    visit.current = {};
    return () => { visit.current = null; };
  }, [visible, sessionScope, householdId]);

  const all = useMemo(() => [...(tags.data ?? []), ...(draftTags ?? [])], [tags.data, draftTags]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const matching = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return all;
    return all.filter((tag) => tag.name.toLowerCase().includes(term));
  }, [all, search]);

  const normalized = normalizeTagName(search);
  const problem = normalized ? validateTagName(search, all) : null;
  // Offer creation only when the typed name is new and valid — an exact
  // existing match should select it, not offer a duplicate.
  const canCreate = normalized !== null && problem === null && Boolean(onStageTag || householdId);

  const create = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    mutationFn: ({ householdId, name }: TagCreation) => withRequestDeadline(
      (signal) => createTag(client, { householdId, name }, signal), unconfirmed,
    ),
    onSuccess: (tag, request) => {
      if (visit.current !== request.visit || !request.isCurrentReader() || tag.household_id !== request.householdId) return;
      setSearch('');
      setError(null);
      request.attach(tag);
    },
    onError: (caught, request) => {
      if (visit.current !== request.visit || !request.isCurrentReader()) return;
      setError(caught instanceof RequestDeadlineError ? unconfirmed : 'Couldn’t create that tag. Try again.');
    },
    onSettled: (_tag, _error, request) => {
      inFlight.current = false;
      if (request.isCurrentReader()) void queryClient.invalidateQueries({ queryKey: ['tags'] });
    },
  });
  const creating = create.isPending;

  function close() {
    if (!inFlight.current) onClose();
  }

  function createSelection() {
    if (!canCreate || !normalized || !visit.current || inFlight.current || !isCurrentSession()) return;
    if (onStageTag) {
      onChange([...selected, onStageTag(normalized)]);
      setSearch('');
    } else if (householdId) {
      inFlight.current = true;
      setError(null);
      create.mutate({ visit: visit.current, householdId, name: normalized, isCurrentReader: isCurrentSession,
        attach: ({ id }) => onChange([...selected, id]) });
    }
  }

  const toggle = (id: string) => {
    if (inFlight.current) return;
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange([...next]);
  };

  return (
    <PickerModal
      surface="bg-ink-50 dark:bg-ink-950"
      aria-label="Tags"
      visible={visible}
      animationType="slide"
      transparent={false}
      onRequestClose={close}
      onDismiss={restoreFocus}
    >
      <View accessibilityViewIsModal className="flex-1 bg-ink-50 dark:bg-ink-950">
        <View className="flex-row items-center justify-between px-4 h-14 border-b border-ink-200 dark:border-ink-800">
          <Pressable
            onPress={() => { if (!inFlight.current) onChange([]); }}
            disabled={creating || selected.length === 0}
            accessibilityState={{ disabled: creating || selected.length === 0 }}
            hitSlop={8}
            accessibilityRole="button"
          >
            <Text
              className={`text-base ${
                selected.length > 0
                  ? 'text-ink-500 dark:text-ink-400'
                  : 'text-transparent'
              }`}
            >
              Clear
            </Text>
          </Pressable>

          <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
            Tags
          </Text>

          <Pressable onPress={close} disabled={creating} accessibilityState={{ disabled: creating }} hitSlop={8} accessibilityRole="button"
            className="disabled:opacity-50">
            <Text className="text-base font-semibold text-mint-600 dark:text-mint-400">
              Done
            </Text>
          </Pressable>
        </View>

        <View className="flex-1 w-full max-w-3xl self-center">
          <View className="px-4 py-3">
            <View className="flex-row items-center bg-white dark:bg-ink-900 border border-ink-300 dark:border-ink-700 rounded-xl h-11 px-3 gap-2">
              <Ionicons name="search" size={18} color={colors.textMuted} accessible={false} aria-hidden />
              <TextInput
                ref={searchInput}
                value={search}
                onChangeText={(value) => {
                  if (inFlight.current) return;
                  setSearch(value);
                  setError(null);
                }}
                editable={!creating}
                placeholder="Search or create a tag"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="words"
                autoCorrect={false}
                accessibilityLabel="Search or create a tag"
                className="flex-1 text-base text-ink-900 dark:text-ink-50"
              />
              {search ? (
                <Pressable
                  onPress={() => {
                    if (inFlight.current) return;
                    setSearch('');
                    setError(null);
                    if (Platform.OS === 'web') searchInput.current?.focus();
                  }}
                  hitSlop={8}
                  disabled={creating}
                  accessibilityRole="button"
                  accessibilityLabel="Clear search"
                >
                  <Ionicons
                    accessible={false} aria-hidden
                    name="close-circle"
                    size={18}
                    color={colors.textMuted}
                  />
                </Pressable>
              ) : null}
            </View>

            {problem && normalized ? (
              <Text className="text-sm text-ink-500 dark:text-ink-400 mt-2">
                {describeTagNameProblem(problem)}
              </Text>
            ) : null}

            {creating ? (
              <Text role="status" accessibilityLiveRegion="polite" className="mt-2 text-sm text-ink-600 dark:text-ink-300">Saving tag…</Text>
            ) : null}
            {error ? (
              <Text role="alert" accessibilityLiveRegion="polite" className="text-sm text-negative mt-2">{error}</Text>
            ) : null}
          </View>

          {tags.isPending ? (
            <View className="py-10">
              <ActivityIndicator color={colors.accent} />
            </View>
          ) : (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerClassName="pb-16"
            >
              {canCreate ? (
                <Pressable
                  onPress={createSelection}
                  disabled={creating}
                  accessibilityRole="button"
                  accessibilityLabel={`Create tag ${normalized}`}
                  className="flex-row items-center gap-3 px-4 py-3.5 active:bg-ink-100 dark:active:bg-ink-800"
                >
                  <Ionicons name="add-circle" size={22} color={colors.accent} accessible={false} aria-hidden />
                  <Text className="flex-1 text-base text-ink-900 dark:text-ink-50">
                    Create{' '}
                    <Text className="font-semibold">"{normalized}"</Text>
                  </Text>
                  {creating ? (
                    <ActivityIndicator size="small" color={colors.accent} accessible={false} />
                  ) : null}
                </Pressable>
              ) : null}

              {matching.length === 0 && !canCreate ? (
                <Text className="text-sm text-ink-500 dark:text-ink-400 px-4 py-6 text-center">
                  {all.length === 0
                    ? 'No tags yet. Type a name above to create your first one.'
                    : `Nothing matches "${search.trim()}".`}
                </Text>
              ) : null}

              {matching.map((tag) => {
                const checked = selectedSet.has(tag.id);

                return (
                  <Pressable
                    key={tag.id}
                    onPress={() => toggle(tag.id)}
                    disabled={creating}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked, disabled: creating }}
                    aria-checked={checked}
                    accessibilityLabel={tag.name}
                    className="flex-row items-center gap-3 px-4 py-3 active:bg-ink-100 dark:active:bg-ink-800"
                  >
                    <View
                      className={`w-5 h-5 rounded-md border-2 items-center justify-center ${
                        checked
                          ? 'bg-mint-600 border-mint-600'
                          : 'border-ink-300 dark:border-ink-600'
                      }`}
                    >
                      {checked ? (
                        <Ionicons name="checkmark" size={13} color="#FFFFFF" accessible={false} aria-hidden />
                      ) : null}
                    </View>

                    <View
                      style={{ backgroundColor: tagColor(tag) }}
                      className="w-2.5 h-2.5 rounded-full"
                    />

                    <Text
                      numberOfLines={1}
                      className="flex-1 text-base text-ink-900 dark:text-ink-50"
                    >
                      {tag.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      </View>
    </PickerModal>
  );
}
