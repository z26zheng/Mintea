import { useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, type TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createTag,
  deleteTag,
  describeTagNameProblem,
  normalizeTagName,
  profileQuery,
  tagColor,
  tagsWithUsageQuery,
  updateTag,
  validateTagName,
  DEFAULT_TAG_COLOR,
  TAG_COLORS,
  type TagColor,
  type TagWithUsage,
} from '@mintea/core';

import { useClient } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { editorRows } from '../../lib/editorRows';
import { editorButton, editorIcon, editorLabel, editorRow, editorTools } from '../../lib/managementStyles';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { useDismiss } from '../../lib/useDismiss';
import { palette } from '../../lib/theme';
import {
  Button,
  Card,
  Divider,
  EmptyState,
  ErrorNotice,
  Field,
  IconBadge,
  IconButton,
  Loading,
  ModalHeader,
  Screen,
} from '../../components/ui';
import { RequireAuth } from '../../components/RequireAuth';

// The same foreground marks the selected colour and the tag in the list.
const swatches: Record<TagColor, { name: string; foreground: string }> = {
  '#74808E': { name: 'Slate', foreground: palette.ink[950] },
  '#1FA678': { name: 'Mint', foreground: palette.ink[950] },
  '#2563EB': { name: 'Blue', foreground: palette.white },
  '#7C3AED': { name: 'Violet', foreground: palette.white },
  '#DB2777': { name: 'Pink', foreground: palette.white },
  '#DC2626': { name: 'Red', foreground: palette.white },
  '#EA580C': { name: 'Orange', foreground: palette.ink[950] },
  '#CA8A04': { name: 'Amber', foreground: palette.ink[950] },
};

/** Swatch row shared by the create and rename forms. */
function ColorPicker({
  label = 'Tag colour',
  value,
  onChange,
  disabled = false,
}: {
  label?: string;
  value: string;
  onChange: (next: TagColor) => void;
  disabled?: boolean;
}) {
  const selected = tagColor({ color: value });
  return (
    <View className="gap-2">
      <Text className="text-xs font-semibold text-ink-600 dark:text-ink-300">Colour · {swatches[selected].name}</Text>
      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}
        {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
        {TAG_COLORS.map((color) => {
          const active = color === selected;
          return (
            <Pressable
              key={color}
              onPress={() => onChange(color)}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityState={{ checked: active, disabled }}
              aria-checked={active}
              accessibilityLabel={swatches[color].name}
              {...(Platform.OS === 'web' ? { tabIndex: active && !disabled ? 0 : -1 } : {})}
              className={`h-[44px] w-[44px] android:h-[48px] android:w-[48px] items-center justify-center rounded-full border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300 ${
                active
                  ? 'border-ink-900 dark:border-ink-50'
                  : 'border-transparent hover:border-ink-300 dark:hover:border-ink-600'
              }`}
            >
              <View style={{ backgroundColor: color }} className="h-[28px] w-[28px] items-center justify-center rounded-full">
                {active ? (
                  <Ionicons aria-hidden accessible={false} name="checkmark" size={16} color={swatches[color].foreground} />
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Tags() {
  const client = useClient();
  const queryClient = useQueryClient();
  const dismiss = useDismiss('/(tabs)/settings');
  const { isLarge } = useBreakpoint();

  const tags = useQuery(tagsWithUsageQuery(client));
  const profile = useQuery(profileQuery(client));

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<TagColor>(DEFAULT_TAG_COLOR);
  const [editing, setEditing] = useState<TagWithUsage | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftColor, setDraftColor] = useState<TagColor>(DEFAULT_TAG_COLOR);
  const [deleting, setDeleting] = useState<TagWithUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const searchInput = useRef<TextInput>(null);
  const [shown, setShown] = useState(50);

  const all = tags.data ?? [];
  const term = search.trim().toLowerCase();
  const matches = all.filter(({ id, name }) => id === editing?.id || id === deleting?.id || name.toLowerCase().includes(term));
  const visible = editorRows(matches, shown, editing?.id ?? deleting?.id);
  const usedTags = all.filter((tag) => tag.transactionCount > 0).length;
  const totalAssignments = all.reduce(
    (total, tag) => total + tag.transactionCount,
    0,
  );

  const newProblem = newName.trim() ? validateTagName(newName, all) : null;
  const canCreate = Boolean(profile.data && tags.isSuccess && normalizeTagName(newName) && newProblem === null);

  const draftProblem =
    editing && draftName.trim()
      ? validateTagName(draftName, all, editing.id)
      : null;
  const canSaveDraft =
    normalizeTagName(draftName) !== null && draftProblem === null;

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['tags'] }),
      queryClient.invalidateQueries({ queryKey: ['transactions'] }),
    ]);

  const create = useMutation({
    mutationFn: async () => {
      if (!profile.data) throw new Error('Profile not loaded yet');
      const name = normalizeTagName(newName);
      if (!name) throw new Error('Enter a tag name');

      return createTag(client, {
        householdId: profile.data.household_id,
        name,
        color: newColor,
      });
    },
    onSuccess: async () => {
      setNewName('');
      setNewColor(DEFAULT_TAG_COLOR);
      setSearch('');
      setError(null);
      await refresh();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not create'),
  });

  const rename = useMutation({
    mutationFn: async () => {
      const name = normalizeTagName(draftName);
      if (!editing || !name) throw new Error('Enter a tag name');

      return updateTag(client, editing, { name, color: draftColor });
    },
    onSuccess: async () => {
      setEditing(null);
      setError(null);
      await refresh();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not save'),
  });

  const remove = useMutation({
    mutationFn: (tag: TagWithUsage) => deleteTag(client, tag),
    onSuccess: async () => {
      setDeleting(null);
      setError(null);
      await refresh();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not delete'),
  });

  const busy = create.isPending || rename.isPending || remove.isPending;
  const refreshTags = () => { void tags.refetch(); };

  return (
    <Screen maxWidth="5xl">
      <ModalHeader
        title="Tags"
        subtitle="Add flexible labels across categories and accounts"
        onClose={dismiss}
      />

      <ScrollView
        contentContainerClassName="pb-16"
        keyboardShouldPersistTaps="handled"
      >
        {error && !editing && !deleting ? <ErrorNotice message={error} onRetry={refreshTags} /> : null}
        {(editing || deleting) && tags.isSuccess && !all.some(({ id }) => id === (editing ?? deleting)?.id) ? (
          <ErrorNotice message="This tag is no longer available." onRetry={() => { setEditing(null); setDeleting(null); refreshTags(); }} />
        ) : null}
        {profile.isError ? <ErrorNotice message="Could not load your household." onRetry={() => { void profile.refetch(); }} /> : null}

        <View
          className={`gap-4 p-4 ${isLarge ? 'flex-row items-start' : ''}`}
        >
          <View className={isLarge ? 'w-[340px] shrink-0 gap-4' : 'gap-4'}>
            <Card className="overflow-hidden p-4">
              <View className="mb-4 flex-row items-center gap-3">
                <IconBadge name="pricetag-outline" size={42} />
                <View className="min-w-0 flex-1">
                  <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
                    Create a tag
                  </Text>
                  <Text className="mt-0.5 text-xs leading-4 text-ink-500 dark:text-ink-400">
                    Use tags for projects, trips, taxes, or reimbursements.
                  </Text>
                </View>
              </View>

              <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                Name
              </Text>
              <Field
                value={newName}
                error={newProblem ? describeTagNameProblem(newProblem) : undefined}
                onChangeText={(value) => {
                  setNewName(value);
                  setError(null);
                }}
                placeholder="Tax deductible"
                autoCapitalize="words"
                accessibilityLabel="New tag name"
                editable={!busy}
                onSubmitEditing={() => { if (canCreate && !busy) create.mutate(); }}
              />

              <View className="mt-4"><ColorPicker value={newColor} onChange={setNewColor} disabled={busy} /></View>

              <Button
                label={create.isPending ? 'Adding…' : 'Add tag'}
                onPress={() => create.mutate()}
                disabled={!canCreate || busy}
                className="mt-5"
              />
            </Card>

            <Card className="p-4">
              <View className="flex-row items-center gap-3">
                <IconBadge name="analytics-outline" size={38} tone="neutral" />
                <View className="min-w-0 flex-1">
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                    Tag coverage
                  </Text>
                  <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                    {tags.isSuccess ? `${usedTags} of ${all.length} used · ${totalAssignments.toLocaleString()} visible assignments` : 'Usage unavailable'}
                  </Text>
                </View>
              </View>
            </Card>
          </View>

          <View className={isLarge ? 'min-w-0 flex-1' : ''}>
            <View className="mb-3 flex-row items-end justify-between gap-3 px-1">
              <View className="min-w-0 flex-1">
                <Text className="text-xs font-semibold uppercase tracking-wider text-mint-700 dark:text-mint-300">
                  Your tags
                </Text>
                <Text className="mt-1 text-xl font-semibold text-ink-900 dark:text-ink-50">
                  Cross-category labels
                </Text>
              </View>
              {tags.isSuccess ? (
                <Text className="text-sm tabular-nums text-ink-500 dark:text-ink-400">
                  {all.length} total
                </Text>
              ) : null}
            </View>

            {tags.isSuccess && all.length > 0 ? <Field ref={searchInput} label="Search tags" role="searchbox" className="mb-3" value={search}
              autoCorrect={false} returnKeyType="search" onChangeText={(value) => { setSearch(value); setShown(50); }}
              accessory={search ? <IconButton className={editorIcon} label="Clear tag search" name="close" onPress={() => {
                setSearch('');
                setShown(50);
                searchInput.current?.focus();
              }} /> : undefined} /> : null}
            {tags.isPending ? (
              <Loading label="Loading tags…" />
            ) : tags.isError ? (
              <ErrorNotice
                message={tags.error.message}
                onRetry={() => tags.refetch()}
              />
            ) : all.length === 0 ? (
              <Card className="overflow-hidden">
                <EmptyState
                  icon="pricetags-outline"
                  title="No tags yet"
                  message="Create a tag to group related activity without changing its category."
                />
              </Card>
            ) : matches.length === 0 ? (
              <Card className="p-4"><Text className="text-sm text-ink-600 dark:text-ink-400">No tags match your search.</Text></Card>
            ) : (
              <Card className="overflow-hidden">
                {visible.map((tag, index) => (
                  <View key={tag.id}>
                    {index > 0 ? <Divider /> : null}

                    {deleting?.id === tag.id ? (
                      // Confirm in place. A panel pinned to the top of the list
                      // would scroll out of view for any tag below the fold.
                      <View className="bg-red-50 p-4 dark:bg-red-950/30">
                        <View className="flex-row items-center gap-3">
                          <IconBadge
                            name="trash-outline"
                            size={38}
                            tone="danger"
                          />
                          <Text className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">
                            Delete "{tag.name}"?
                          </Text>
                        </View>
                        <Text className="mb-4 mt-3 text-sm leading-5 text-ink-500 dark:text-ink-400">
                          {`Used on ${tag.transactionCount} transaction${tag.transactionCount === 1 ? '' : 's'} you can see. `}
                          Deleting it removes this label throughout the household. The transactions are kept.
                        </Text>
                        {error ? <ErrorNotice message={error} onRetry={refreshTags} /> : null}
                        <View className="flex-row flex-wrap gap-[8px]">
                          <Button
                            label="Cancel"
                            variant="secondary"
                            onPress={() => { setDeleting(null); setError(null); }}
                            disabled={busy}
                            className={editorButton}
                          />
                          <Button
                            label={remove.isPending ? 'Deleting…' : 'Delete'}
                            variant="danger"
                            disabled={busy}
                            onPress={() => remove.mutate(deleting)}
                            className={editorButton}
                          />
                        </View>
                      </View>
                    ) : editing?.id === tag.id ? (
                      <View className="bg-ink-50/80 p-4 dark:bg-ink-800/40">
                        <View className="mb-3 flex-row items-center gap-3">
                          <View
                            style={{ backgroundColor: draftColor }}
                            className="h-[40px] w-[40px] shrink-0 items-center justify-center rounded-xl"
                          >
                            <Ionicons aria-hidden accessible={false}
                              name="pricetag"
                              size={18}
                              color={swatches[draftColor].foreground}
                            />
                          </View>
                          <Text className="min-w-0 shrink text-base font-semibold text-ink-900 dark:text-ink-50">
                            Edit tag
                          </Text>
                        </View>
                        <Field
                          value={draftName}
                          error={draftProblem ? describeTagNameProblem(draftProblem) : undefined}
                          onChangeText={setDraftName}
                          autoFocus
                          editable={!busy}
                          accessibilityLabel={`Rename ${tag.name}`}
                          onSubmitEditing={() =>
                            canSaveDraft && !busy && rename.mutate()
                          }
                        />
                        {error ? <ErrorNotice message={error} onRetry={refreshTags} /> : null}

                        <View className="mt-3">
                          <ColorPicker
                            label={`Colour for ${tag.name}`}
                            value={draftColor}
                            onChange={setDraftColor}
                            disabled={busy}
                          />
                        </View>

                        <View className="mt-4 flex-row flex-wrap gap-[8px]">
                          <Button
                            label="Cancel"
                            variant="secondary"
                            onPress={() => { setEditing(null); setError(null); }}
                            disabled={busy}
                            className={editorButton}
                          />
                          <Button
                            label={rename.isPending ? 'Saving…' : 'Save'}
                            onPress={() => rename.mutate()}
                            disabled={!canSaveDraft || busy}
                            className={editorButton}
                          />
                        </View>
                      </View>
                    ) : (
                      <View className={editorRow}>
                        <View className={editorLabel}>
                          <View
                            style={{ backgroundColor: tagColor(tag) }}
                            className="h-[40px] w-[40px] shrink-0 items-center justify-center rounded-xl"
                          >
                            <Ionicons aria-hidden accessible={false}
                              name="pricetag"
                              size={18}
                              color={swatches[tagColor(tag)].foreground}
                            />
                          </View>

                          <View className="min-w-0 flex-1">
                            <Text className="text-base font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                              {tag.name}
                            </Text>
                            <Text className="mt-0.5 text-sm text-ink-500 dark:text-ink-400">
                              {tag.transactionCount === 0
                                ? 'Not used yet'
                                : `${tag.transactionCount} transaction${
                                    tag.transactionCount === 1 ? '' : 's'
                                  }`}
                            </Text>
                          </View>
                        </View>
                        <View className={editorTools}>
                          <IconButton className={editorIcon}
                            name="pencil-outline"
                            label={`Edit ${tag.name}`}
                            disabled={busy}
                            onPress={() => {
                              setDeleting(null);
                              setEditing(tag);
                              setDraftName(tag.name);
                              setDraftColor(tagColor(tag));
                              setError(null);
                            }}
                          />

                          <IconButton className={editorIcon}
                            name="trash-outline"
                            label={`Delete ${tag.name}`}
                            tone="danger"
                            disabled={busy}
                            onPress={() => {
                              setEditing(null);
                              setDeleting(tag);
                              setError(null);
                            }}
                          />
                        </View>
                      </View>
                    )}
                  </View>
                ))}
                {matches.length > visible.length ? <Button label="Show more tags" variant="ghost" className="self-start px-4"
                  onPress={() => setShown((count) => count + 50)} /> : null}
              </Card>
            )}
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

export default function TagsRoute() {
  return (
    <RequireAuth>
      <Tags />
    </RequireAuth>
  );
}
