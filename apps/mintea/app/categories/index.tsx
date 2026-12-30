import { useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, type TextInput, View } from 'react-native';
import { Switch } from '../../components/Switch';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  categoryTreeQuery,
  createCategory,
  createCategoryGroup,
  deleteCategory,
  deleteCategoryGroup,
  describeGroupNameProblem,
  destinationsFor,
  moveInOrder,
  normalizeGroupName,
  profileQuery,
  reorderCategoryGroups,
  updateCategory,
  updateCategoryGroup,
  validateGroupName,
  type CategoryGroupRow,
  type CategoryRow,
  type CategoryType,
} from '@mintea/core';

import { useClient } from '../../lib/auth';
import {
  Button,
  Card,
  Divider,
  ErrorNotice,
  Field,
  IconBadge,
  IconButton,
  Loading,
  ModalHeader,
  Screen,
} from '../../components/ui';
import { RequireAuth } from '../../components/RequireAuth';
import { useBreakpoint } from '../../lib/breakpoints';
import { editorRows } from '../../lib/editorRows';
import { editorButton, editorIcon, editorLabel, editorRow, editorTools } from '../../lib/managementStyles';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { choicePill, segmentLabel } from '../../lib/segmentStyles';
import { useDismiss } from '../../lib/useDismiss';
import { useTheme } from '../../lib/theme';
import { LedgerActionChoice, LedgerActionDialog } from '../../components/LedgerActionDialog';

const GROUP_TYPES: Array<{ value: CategoryType; label: string }> = [
  { value: 'expense', label: 'Spending' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
];

const groupTypeLabel = (type: CategoryType) =>
  GROUP_TYPES.find((option) => option.value === type)?.label ?? type;

function CategoryChoices<T extends string>({ label, choices, selected, onChange, disabled = false }: {
  label: string;
  choices: ReadonlyArray<{ value: T; label: string }>;
  selected: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  // A replacement group needs an explicit choice. Let Tab enter the
  // list even before a selection or if the selection has disappeared.
  const tabStop = choices.find((choice) => choice.value === selected) ?? choices[0];
  return (
    <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}
      {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
      {choices.map((choice) => {
        const checked = selected === choice.value;
        return (
          <Pressable key={choice.value} disabled={disabled} onPress={() => onChange(choice.value)}
            accessibilityRole="radio" accessibilityLabel={choice.label} accessibilityState={{ checked, disabled }}
            aria-checked={checked} {...(Platform.OS === 'web' ? { tabIndex: !disabled && choice === tabStop ? 0 : -1 } : {})}
            className={`${choicePill(checked)} px-3`}>
            <Text className={`min-w-0 shrink text-center text-sm font-semibold web:[overflow-wrap:anywhere] ${segmentLabel(checked)}`}>
              {choice.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Category management. Renaming and re-icon-ing happen inline; deleting asks
 * where the existing transactions should go, because silently orphaning a
 * year of history is the kind of thing you only forgive once.
 */
function Categories() {
  const client = useClient();
  const dismiss = useDismiss('/(tabs)/settings');
  const queryClient = useQueryClient();
  const { isLarge } = useBreakpoint();
  const { colors } = useTheme();

  const tree = useQuery(categoryTreeQuery(client));
  const profile = useQuery(profileQuery(client));

  const [editingCategory, setEditingCategory] = useState<CategoryRow | null>(null);
  const editingId = editingCategory?.id;
  const [draftName, setDraftName] = useState('');
  const [draftIcon, setDraftIcon] = useState('');
  const [draftExcluded, setDraftExcluded] = useState(false);
  const [addingToGroup, setAddingToGroup] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [deleting, setDeleting] = useState<CategoryRow | null>(null);
  const [destinationCategory, setDestinationCategory] = useState<CategoryRow | null>(null);
  const [reassigning, setReassigning] = useState(false);
  const [replacementSearch, setReplacementSearch] = useState('');
  const [shownReplacements, setShownReplacements] = useState(12);
  const [search, setSearch] = useState('');
  const searchInput = useRef<TextInput>(null);
  const [shownByGroup, setShownByGroup] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingGroup, setEditingGroup] = useState<CategoryGroupRow | null>(null);
  const editingGroupId = editingGroup?.id;
  const [groupDraftName, setGroupDraftName] = useState('');
  const [groupDraftType, setGroupDraftType] = useState<CategoryType>('expense');
  const [deletingGroup, setDeletingGroup] = useState<(CategoryGroupRow & { categoryCount: number }) | null>(null);
  const [moveToGroupId, setMoveToGroupId] = useState<string | null>(null);
  const [addingGroup, setAddingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupType, setNewGroupType] = useState<CategoryType>('expense');

  const allGroups = tree.data ?? [];
  const destinations = deletingGroup ? destinationsFor(allGroups, deletingGroup.id) : [];
  const totalCategories = (tree.data ?? []).reduce(
    (total, group) => total + group.categories.length,
    0,
  );

  const groupNameProblem =
    editingGroupId && groupDraftName.trim()
      ? validateGroupName(groupDraftName, allGroups, editingGroupId)
      : null;

  const newGroupProblem = newGroupName.trim()
    ? validateGroupName(newGroupName, allGroups)
    : null;

  const refreshAll = () => queryClient.invalidateQueries();

  const addGroup = useMutation({
    mutationFn: async () => {
      if (!profile.data) throw new Error('Profile not loaded yet');
      const name = normalizeGroupName(newGroupName);
      if (!name) throw new Error('Enter a group name');

      return createCategoryGroup(client, {
        householdId: profile.data.household_id,
        name,
        type: newGroupType,
        // One past the highest position, not the count: deleting a group
        // leaves a gap, after which the count collides with an existing row
        // and two groups share an order, making their sequence undefined.
        displayOrder:
          allGroups.reduce((max, group) => Math.max(max, group.display_order), -1) + 1,
      });
    },
    onMutate: () => search,
    onSuccess: async (group, _variables, startedSearch) => {
      setAddingGroup(false);
      setNewGroupName('');
      setNewGroupType('expense');
      setError(null);
      revealCreated(group.name, startedSearch);
      await refreshAll();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not add group'),
  });

  const renameGroup = useMutation({
    mutationFn: async (group: CategoryGroupRow) => {
      const name = normalizeGroupName(groupDraftName);
      if (!name) throw new Error('Enter a group name');
      return updateCategoryGroup(client, group.id, { name, type: groupDraftType }, group);
    },
    onSuccess: async () => {
      setEditingGroup(null);
      setError(null);
      await refreshAll();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not save group'),
  });

  const removeGroup = useMutation({
    mutationFn: (group: CategoryGroupRow & { categoryCount: number }) =>
      deleteCategoryGroup(client, group, moveToGroupId, group.categoryCount),
    onSuccess: async (moved: number) => {
      setDeletingGroup(null);
      setMoveToGroupId(null);
      setError(null);
      await refreshAll();
      if (moved > 0) {
        setNotice(
          `Moved ${moved} categor${moved === 1 ? 'y' : 'ies'} and removed the group.`,
        );
      }
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not remove group'),
  });

  const reorder = useMutation({
    mutationFn: (orderedIds: string[]) =>
      reorderCategoryGroups(client, orderedIds),
    onSuccess: refreshAll,
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not reorder'),
  });

  const groupCategoryCount = (groupId: string) =>
    (tree.data ?? []).find((group) => group.id === groupId)?.categories.length ?? 0;

  const moveGroup = (from: number, to: number) => {
    const current = (tree.data ?? []).map((group) => group.id);
    const next = moveInOrder(current, from, to);
    // moveInOrder returns the same array when the move is a no-op, so an
    // arrow at either end does not fire a pointless write.
    if (next !== current) reorder.mutate(next);
  };

  const rename = useMutation({
    mutationFn: (category: CategoryRow) =>
      updateCategory(client, category.id, {
        name: draftName.trim(),
        icon: draftIcon.trim() || category.icon,
        exclude_from_budget: draftExcluded,
      }, category.updated_at),
    onSuccess: async () => {
      setEditingCategory(null);
      setError(null);
      await queryClient.invalidateQueries();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not rename'),
  });

  const add = useMutation({
    mutationFn: (groupId: string) => {
      if (!profile.data) throw new Error('Profile not loaded yet');

      return createCategory(client, {
        householdId: profile.data.household_id,
        groupId,
        name: newName.trim(),
      });
    },
    onMutate: () => search,
    onSuccess: async (category, _groupId, startedSearch) => {
      setAddingToGroup(null);
      setNewName('');
      setError(null);
      revealCreated(category.name, startedSearch);
      await refreshAll();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not add'),
  });

  const remove = useMutation({
    mutationFn: ({
      category,
      reassignTo,
    }: {
      category: CategoryRow;
      reassignTo: string | null;
    }) => deleteCategory(client, category, reassignTo),
    onSuccess: async () => {
      setDeleting(null);
      setDestinationCategory(null);
      setError(null);
      await queryClient.invalidateQueries();
    },
    onError: (caught) =>
      setError(caught instanceof Error ? caught.message : 'Could not delete'),
  });

  function updateSearch(value: string) {
    setSearch(value);
    setShownByGroup({});
  }

  function revealCreated(name: string, startedSearch: string | undefined) {
    setSearch((current) => current === startedSearch && current.trim() ? name : current);
    setNotice(`Added ${name}.`);
  }

  const busy = addGroup.isPending || renameGroup.isPending || removeGroup.isPending || reorder.isPending ||
    rename.isPending || add.isPending || remove.isPending;
  const term = search.trim().toLowerCase();
  const matchingGroups = allGroups.map((group, index) => ({
    group,
    index,
    categories: !term || group.name.toLowerCase().includes(term) ? group.categories : group.categories.filter((category) =>
      category.id === editingId || category.name.toLowerCase().includes(term)),
  })).filter(({ group, categories }) => !term || group.name.toLowerCase().includes(term) ||
    categories.length > 0 || editingGroupId === group.id || addingToGroup === group.id)
    .map(({ group, index, categories }) => ({
      group, index, categories,
      visible: editorRows(categories, shownByGroup[group.id] ?? 24, editingId),
    }));
  const deletingType = allGroups.find(({ id }) => id === deleting?.group_id)?.type;
  const replacements = deleting ? allGroups.filter(({ type }) => type === deletingType).flatMap((group) =>
    group.categories.filter(({ id }) => id !== deleting.id).map((category) => ({ category, groupName: group.name }))) : [];
  const replacementTerm = replacementSearch.trim().toLowerCase();
  const matchingReplacements = replacements.filter(({ category, groupName }) =>
    category.name.toLowerCase().includes(replacementTerm) || groupName.toLowerCase().includes(replacementTerm));

  return (
    <Screen maxWidth="5xl">
      <ModalHeader
        title="Categories"
        subtitle="Organize how every transaction rolls into reports"
        onClose={() => dismiss()}
      />

      <ScrollView contentContainerClassName="pb-16" keyboardShouldPersistTaps="handled">
        {error && !deleting && !deletingGroup ? <ErrorNotice message={error} onRetry={() => { void tree.refetch(); }} /> : null}
        {tree.isPending ? <Loading label="Loading categories…" /> : tree.isError ? (
          <ErrorNotice message="Could not load categories and groups." onRetry={() => { void tree.refetch(); }} />
        ) : <>
        {profile.isError ? <ErrorNotice message="Could not load your household." onRetry={() => { void profile.refetch(); }} /> : null}

        {notice ? (
          <Card className="mx-4 mt-4 flex-row items-center gap-3 border-mint-200 bg-mint-50 p-4 dark:border-mint-900 dark:bg-mint-950/40">
            <Ionicons aria-hidden accessible={false}
              name="checkmark-circle"
              size={20}
              color={colors.accent}
            />
            <Text
              accessibilityLiveRegion="polite"
              className="min-w-0 flex-1 text-sm text-mint-800 dark:text-mint-200"
            >
              {notice}
            </Text>
          </Card>
        ) : null}

        <Card className="mx-4 mt-4 overflow-hidden">
          <View className="h-1 bg-mint-500" />
          <View
            className={`gap-4 p-4 ${
              isLarge ? 'flex-row items-center justify-between' : ''
            }`}
          >
            <View className="min-w-0 flex-1 flex-row items-center gap-3">
              <IconBadge name="folder-open-outline" size={42} />
              <View className="min-w-0 flex-1">
                <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
                  Your reporting structure
                </Text>
                <Text className="mt-0.5 text-sm leading-5 text-ink-500 dark:text-ink-400">
                  Groups decide whether categories count as spending, income, or
                  transfers.
                </Text>
              </View>
            </View>
            <View className="flex-row flex-wrap gap-2">
              <View className="min-w-[92px] max-w-full rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-800">
                <Text className="text-xl font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                  {tree.data?.length ?? 0}
                </Text>
                <Text className="text-xs text-ink-500 dark:text-ink-400">
                  Groups
                </Text>
              </View>
              <View className="min-w-[92px] max-w-full rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-800">
                <Text className="text-xl font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                  {totalCategories}
                </Text>
                <Text className="text-xs text-ink-500 dark:text-ink-400">
                  Categories
                </Text>
              </View>
            </View>
          </View>
        </Card>

        {deletingGroup ? (
          <LedgerActionDialog title={`Delete ${deletingGroup.name}?`}
            onClose={() => { if (!busy) { setDeletingGroup(null); setError(null); } }}>
            {error ? <ErrorNotice message={error} /> : null}
            {deletingGroup.categoryCount === 0 ? (
              <Text className="text-sm text-ink-500 dark:text-ink-400 mt-1 mb-4">
                It has no categories, so nothing else changes.
              </Text>
            ) : !destinations.length ? (
              <Text className="mt-1 mb-4 text-sm text-ink-600 dark:text-ink-300">
                Create another group first so you can move these categories before deleting this group.
              </Text>
            ) : (
              <>
                <Text className="text-sm text-ink-500 dark:text-ink-400 mt-1">
                  It holds {deletingGroup.categoryCount} categor
                  {deletingGroup.categoryCount === 1 ? 'y' : 'ies'}.
                  Categories keep their transaction assignments. Moving them to a different reporting type can change reports and budgets.
                </Text>

                <Text className="mt-4 text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                  Move them to
                </Text>
                <View className="mt-2">
                  <CategoryChoices label="Destination group" disabled={busy}
                    choices={destinations.map((group) => ({
                      value: group.id, label: `${group.name} · ${groupTypeLabel(group.type)}`,
                    }))}
                    selected={moveToGroupId} onChange={setMoveToGroupId} />
                </View>
                <View className="h-4" />
              </>
            )}

            <View className="flex-row flex-wrap gap-[8px]">
              <Button
                label="Cancel"
                variant="secondary"
                disabled={busy}
                onPress={() => {
                  setDeletingGroup(null);
                  setMoveToGroupId(null);
                }}
                className={editorButton}
              />
              <Button
                label={removeGroup.isPending ? 'Removing…' : 'Delete group'}
                variant="danger"
                disabled={
                  busy || (deletingGroup.categoryCount > 0 && !destinations.some(({ id }) => id === moveToGroupId))
                }
                onPress={() => removeGroup.mutate(deletingGroup)}
                className={editorButton}
              />
            </View>
          </LedgerActionDialog>
        ) : null}

        {deleting ? (
          <LedgerActionDialog title={reassigning ? 'Choose a replacement category' : `Delete ${deleting.name}?`}
            onClose={() => {
              if (busy) return;
              if (reassigning) setReassigning(false);
              else { setDeleting(null); setError(null); }
            }}>
            {reassigning ? <>
              <Field label="Search categories and groups" value={replacementSearch} autoFocus autoCorrect={false}
                onChangeText={(value) => { setReplacementSearch(value); setShownReplacements(12); }} />
              {matchingReplacements.slice(0, shownReplacements).map(({ category, groupName }) => (
                <LedgerActionChoice key={category.id} label={category.name} detail={groupName} onPress={() => {
                  setDestinationCategory(category);
                  setReassigning(false);
                }} />
              ))}
              {!matchingReplacements.length ? <Text className="text-sm text-ink-500 dark:text-ink-400">No replacement categories match your search.</Text> : null}
              {matchingReplacements.length > shownReplacements ? (
                <Button label="Show more categories" variant="ghost" onPress={() => setShownReplacements((count) => count + 12)} />
              ) : null}
              <Button label="Back" variant="secondary" onPress={() => setReassigning(false)} />
            </> : <>
            {error ? <ErrorNotice message={error} /> : null}
            <Text className="text-sm text-ink-500 dark:text-ink-400 mt-1 mb-4">
              {destinationCategory
                ? `Its transactions will move to ${destinationCategory.name}.`
                : 'Choose a replacement or confirm that its transactions should become uncategorized.'}
            </Text>

            <View className="gap-3">
              <Button
                label={destinationCategory ? 'Choose a different replacement' : 'Choose a replacement category'}
                variant="secondary"
                disabled={busy || replacements.length === 0}
                onPress={() => { setReplacementSearch(''); setShownReplacements(12); setReassigning(true); }}
              />
              <Button
                label={destinationCategory ? 'Move transactions and delete' : 'Delete and uncategorize transactions'}
                variant="danger"
                loading={remove.isPending}
                disabled={busy}
                onPress={() =>
                  remove.mutate({ category: deleting, reassignTo: destinationCategory?.id ?? null })
                }
              />
              {destinationCategory ? <Button label="Clear replacement" variant="ghost" onPress={() => setDestinationCategory(null)} disabled={busy} /> : null}
              <Button
                label="Cancel"
                variant="ghost"
                disabled={busy}
                onPress={() => { setDeleting(null); setError(null); }}
              />
            </View>
            </>}
          </LedgerActionDialog>
        ) : null}

        <Field ref={searchInput} className="mx-4 mt-4" label="Search categories and groups" role="searchbox" value={search}
          autoCorrect={false} returnKeyType="search" onChangeText={updateSearch}
          accessory={search ? <IconButton className={editorIcon} label="Clear category search" name="close" onPress={() => {
            updateSearch('');
            searchInput.current?.focus();
          }} /> : undefined} />
        {addingGroup ? (
          <Card className="mx-4 mt-3 overflow-hidden p-4">
            <View className="mb-4 flex-row items-center gap-3">
              <IconBadge name="add-circle-outline" size={40} />
              <View className="min-w-0 flex-1">
                <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
                  New group
                </Text>
                <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                  Choose how its categories should count in reports.
                </Text>
              </View>
            </View>
            <Field
              value={newGroupName}
              error={newGroupProblem ? describeGroupNameProblem(newGroupProblem, newGroupName) : undefined}
              onChangeText={setNewGroupName}
              autoFocus
              editable={!busy}
              onSubmitEditing={() => { if (normalizeGroupName(newGroupName) && !newGroupProblem && !busy && profile.data) addGroup.mutate(); }}
              placeholder="Subscriptions"
              accessibilityLabel="New group name"
            />

            <View className="mt-4">
              <CategoryChoices label="New group reporting type" choices={GROUP_TYPES} disabled={busy}
                selected={newGroupType} onChange={setNewGroupType} />
            </View>

            <View className="mt-4 flex-row flex-wrap gap-[8px]">
              <Button
                label="Cancel"
                variant="secondary"
                onPress={() => {
                  setAddingGroup(false);
                  setNewGroupName('');
                }}
                className={editorButton}
              />
              <Button
                label={addGroup.isPending ? 'Adding…' : 'Add group'}
                disabled={
                  normalizeGroupName(newGroupName) === null ||
                  newGroupProblem !== null ||
                  busy || !profile.data
                }
                onPress={() => addGroup.mutate()}
                className={editorButton}
              />
            </View>
          </Card>
        ) : (
          <View className="mt-3 px-4">
            <Button
              label="New group"
              className="self-start"
              disabled={busy || !profile.data}
              onPress={() => {
                setAddingGroup(true);
                setEditingGroup(null);
                setError(null);
              }}
            />
          </View>
        )}

        {matchingGroups.length === 0 ? <Text className="px-4 py-5 text-sm text-ink-500 dark:text-ink-400">
          {term ? 'No categories or groups match your search.' : 'Add a group to create your first category.'}
        </Text> : null}

        <View
          className={
            isLarge ? 'flex-row flex-wrap items-start px-2' : undefined
          }
        >
          {matchingGroups.map(({ group, index: groupIndex, categories, visible }) => (
          <View
            key={group.id}
            className={isLarge ? 'mt-4 w-1/2 px-2' : 'mt-4 px-4'}
          >
            {editingGroupId === group.id ? (
              <Card className="overflow-hidden p-4">
                <View className="mb-4 flex-row items-center gap-3">
                  <IconBadge name="create-outline" size={38} />
                  <View className="min-w-0 flex-1">
                    <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
                      Edit group
                    </Text>
                    <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                      This classification changes report calculations.
                    </Text>
                  </View>
                </View>
                <Field
                  value={groupDraftName}
                  error={groupNameProblem ? describeGroupNameProblem(groupNameProblem, groupDraftName) : undefined}
                  onChangeText={setGroupDraftName}
                  autoFocus
                  editable={!busy}
                  onSubmitEditing={() => {
                    if (editingGroup && normalizeGroupName(groupDraftName) && !groupNameProblem && !busy) renameGroup.mutate(editingGroup);
                  }}
                  accessibilityLabel={`Rename ${group.name}`}
                />

                <Text className="mt-4 text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                  Counts as
                </Text>
                <View className="mt-2">
                  <CategoryChoices label={`Reporting type for ${group.name}`} choices={GROUP_TYPES} disabled={busy}
                    selected={groupDraftType} onChange={setGroupDraftType} />
                </View>
                <Text className="mt-2 text-xs leading-4 text-ink-500 dark:text-ink-400">
                  This changes how every category in the group counts toward spending, income or transfers in your reports.
                </Text>

                <View className="mt-4 flex-row flex-wrap items-center gap-[8px]">
                  <IconButton className={editorIcon}
                    name="arrow-up"
                    label={`Move ${group.name} up`}
                    onPress={() => moveGroup(groupIndex, groupIndex - 1)}
                    disabled={busy || groupIndex === 0 || Boolean(term)}
                  />
                  <IconButton className={editorIcon}
                    name="arrow-down"
                    label={`Move ${group.name} down`}
                    onPress={() => moveGroup(groupIndex, groupIndex + 1)}
                    disabled={busy || groupIndex === allGroups.length - 1 || Boolean(term)}
                  />

                  <View className="flex-1" />

                  <IconButton className={editorIcon}
                    name="trash-outline"
                    label={`Delete ${group.name}`}
                    tone="danger"
                    disabled={busy}
                    onPress={() => {
                      setError(null);
                      setDeletingGroup({ ...group, categoryCount: groupCategoryCount(group.id) });
                      setMoveToGroupId(null);
                    }}
                  />
                </View>

                <View className="mt-4 flex-row flex-wrap gap-[8px]">
                  <Button
                    label="Cancel"
                    variant="secondary"
                    onPress={() => { setEditingGroup(null); setError(null); }}
                    disabled={busy}
                    className={editorButton}
                  />
                  <Button
                    label={renameGroup.isPending ? 'Saving…' : 'Save'}
                    disabled={groupNameProblem !== null || !normalizeGroupName(groupDraftName) || busy}
                    onPress={() => { if (editingGroup) renameGroup.mutate(editingGroup); }}
                    className={editorButton}
                  />
                </View>
              </Card>
            ) : (
              <View className="mb-2 flex-row flex-wrap items-center justify-between gap-[10px] px-1">
                <View className="min-w-0 grow shrink basis-[120px] web:basis-[8rem]">
                  <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                    {group.name}
                  </Text>
                  <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                    {groupTypeLabel(group.type)} · {group.categories.length}{' '}
                    categor{group.categories.length === 1 ? 'y' : 'ies'}
                  </Text>
                </View>
                <View className={editorTools}>
                  <IconButton className={editorIcon}
                    name="pencil-outline"
                    label={`Edit group ${group.name}`}
                    disabled={busy}
                    onPress={() => {
                      setEditingGroup(group);
                      setGroupDraftName(group.name);
                      setGroupDraftType(group.type);
                      setAddingToGroup(null);
                      setError(null);
                    }}
                  />
                  <IconButton className={editorIcon}
                    name={
                      addingToGroup === group.id ? 'close' : 'add'
                    }
                    label={
                      addingToGroup === group.id
                        ? `Cancel adding to ${group.name}`
                        : `Add category to ${group.name}`
                    }
                    tone="accent"
                    disabled={busy || !profile.data}
                    onPress={() => {
                      setAddingToGroup(
                        addingToGroup === group.id ? null : group.id,
                      );
                      setNewName('');
                    }}
                  />
                </View>
              </View>
            )}

            <Card className="overflow-hidden">
              {addingToGroup === group.id ? (
                <View className="flex-row items-center gap-2 bg-mint-50/60 p-3 dark:bg-mint-950/20">
                  <Field
                    value={newName}
                    onChangeText={setNewName}
                    placeholder="Category name"
                    autoFocus
                    accessibilityLabel={`New category in ${group.name}`}
                    editable={!busy}
                    onSubmitEditing={() => { if (newName.trim() && profile.data && !busy) add.mutate(group.id); }}
                    compact className="min-w-0 flex-1"
                  />
                  <IconButton className={editorIcon}
                    name="checkmark"
                    label={`Save category in ${group.name}`}
                    tone="accent"
                    disabled={!newName.trim() || busy || !profile.data}
                    onPress={() => newName.trim() && add.mutate(group.id)}
                  />
                </View>
              ) : null}

              {visible.map((category, index) => (
                <View key={category.id}>
                  {index > 0 || addingToGroup === group.id ? <Divider /> : null}

                  {editingId === category.id ? (
                    <View className="gap-3 bg-ink-50/80 p-3 dark:bg-ink-800/50">
                      <View className="flex-row flex-wrap items-center gap-2">
                        <Field
                          value={draftIcon}
                          onChangeText={setDraftIcon}
                          editable={!busy}
                          accessibilityLabel={`Icon for ${category.name}`}
                          compact textAlign="center" className="w-[60px]"
                          maxLength={24}
                        />
                        <Field
                          value={draftName}
                          onChangeText={setDraftName}
                          autoFocus
                          accessibilityLabel={`Name for ${category.name}`}
                          editable={!busy}
                          onSubmitEditing={() => { if (editingCategory && draftName.trim() && !busy) rename.mutate(editingCategory); }}
                          compact className="min-w-0 max-w-full grow basis-[160px]"
                        />
                        <IconButton className={editorIcon}
                          name="checkmark"
                          label={`Save ${category.name}`}
                          tone="accent"
                          disabled={busy || !draftName.trim()}
                          onPress={() => { if (editingCategory) rename.mutate(editingCategory); }}
                        />
                        <IconButton className={editorIcon}
                          name="close"
                          label={`Cancel editing ${category.name}`}
                          disabled={busy}
                          onPress={() => { setEditingCategory(null); setError(null); }}
                        />
                      </View>
                      {group.type === 'expense' && category.system_key !== 'uncategorized' ? (
                        <View className="flex-row items-center justify-between gap-3 px-1">
                          <View className="min-w-0 flex-1">
                            <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">Include in budget</Text>
                            <Text className="text-xs text-ink-500 dark:text-ink-400">Uses posted activity in the monthly budget.</Text>
                          </View>
                          <Switch
                            accessibilityLabel={`Include ${category.name} in budget`}
                            value={!draftExcluded}
                            onValueChange={(include) => setDraftExcluded(!include)}
                            disabled={rename.isPending}
                          />
                        </View>
                      ) : null}
                    </View>
                  ) : (
                    <View className={editorRow}>
                      <View className={editorLabel}>
                        <View className="h-[40px] w-[40px] shrink-0 items-center justify-center rounded-xl bg-ink-50 dark:bg-ink-800">
                          <Text className="text-lg" maxFontSizeMultiplier={1.5} aria-hidden accessible={false}>{category.icon}</Text>
                        </View>
                        <View className="min-w-0 flex-1">
                          <Text className="text-base font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                            {category.name}
                          </Text>
                          {(category.is_system || (group.type === 'expense' && category.exclude_from_budget)) ? (
                            <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                              {group.type === 'expense' && category.exclude_from_budget ? 'Excluded from budget' : 'System category'}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                      <View className={editorTools}>
                        <IconButton className={editorIcon}
                          name="pencil-outline"
                          label={`Edit ${category.name}`}
                          disabled={busy}
                          onPress={() => {
                            setError(null);
                            setEditingCategory(category);
                            setDraftName(category.name);
                            setDraftIcon(category.icon);
                            setDraftExcluded(category.exclude_from_budget);
                          }}
                        />

                        {/* System categories are load-bearing — ingest falls back
                            to "Uncategorized", transfers need "Transfer". */}
                        {category.is_system ? null : (
                          <IconButton className={editorIcon}
                            name="trash-outline"
                            label={`Delete ${category.name}`}
                            tone="danger"
                            disabled={busy}
                            onPress={() => {
                              setError(null);
                              setDestinationCategory(null);
                              setDeleting(category);
                            }}
                          />
                        )}
                      </View>
                    </View>
                  )}
                </View>
              ))}
              {categories.length > visible.length ? (
                <Button label={`Show more in ${group.name}`} variant="ghost" className="self-start px-4"
                  onPress={() => setShownByGroup((shown) => ({ ...shown, [group.id]: (shown[group.id] ?? 24) + 24 }))} />
              ) : null}

              {categories.length === 0 && addingToGroup !== group.id ? (
                <Text className="text-sm text-ink-500 dark:text-ink-400 p-4">
                  No categories in this group.
                </Text>
              ) : null}
            </Card>
          </View>
          ))}
        </View>

        </>}
      </ScrollView>

    </Screen>
  );
}

export default function CategoriesRoute() {
  return (
    <RequireAuth>
      <Categories />
    </RequireAuth>
  );
}
