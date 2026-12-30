import { useId, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, TextInput, View, type TextInputSubmitEditingEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatMoney, type CategoryRow } from '@mintea/core';

import { enterPickerResults, movePickerFocus } from '../../lib/choiceKeyboard';
import { useTheme } from '../../lib/theme';
import { Field } from '../ui';
import { BudgetDialog } from './BudgetDialog';

type Choice = { category: CategoryRow; limit?: number | undefined; suggestion?: number | undefined };
type Group = { id: string; name: string; choices: Choice[] };

export function BudgetCategoryPicker({
  title, groups, showLimits, close, select, visible, onDismiss,
}: {
  title: string;
  groups: Group[];
  showLimits: boolean;
  close: () => void;
  select: (category: CategoryRow) => void;
  visible?: boolean | undefined;
  onDismiss?: (() => void) | undefined;
}) {
  const { colors } = useTheme();
  const web = Platform.OS === 'web';
  const searchInput = useRef<TextInput>(null);
  const firstResult = useRef<View>(null);
  const searchId = useId();
  const [search, setSearch] = useState('');
  const match = search.trim().toLocaleLowerCase();
  const results = groups.map((group) => ({
    ...group,
    choices: group.choices.filter(({ category }) =>
      `${category.name} ${group.name}`.toLocaleLowerCase().includes(match)),
  })).filter(({ choices }) => choices.length > 0);
  const firstCategoryId = results[0]?.choices[0]?.category.id;

  function focusFirstResult({ nativeEvent }: TextInputSubmitEditingEvent) {
    const key = nativeEvent as typeof nativeEvent & Partial<KeyboardEvent>;
    const target = firstResult.current;
    if (visible === false || !firstCategoryId || !target || key.text !== search ||
        key.isComposing || key.keyCode === 229 || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) return;
    if (!web) Keyboard.dismiss();
    target.focus();
    if (!web) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }

  return (
    <BudgetDialog title={title} headingLevel={2} focusTarget={searchInput} focusTargetId={searchId} close={close} visible={visible} onDismiss={onDismiss}>
      <View className="gap-4" {...(web ? { onKeyDownCapture: (event: Parameters<typeof enterPickerResults>[0]) => {
        if (visible !== false && event.nativeEvent.keyCode !== 229) enterPickerResults(event);
      } } : {})}>
        <Field ref={searchInput} nativeID={searchId} label="Find a category" value={search} onChangeText={setSearch}
          placeholder="Name or group" autoCorrect={false} returnKeyType="search" submitBehavior="submit"
          onSubmitEditing={focusFirstResult} />
        {results.length ? (
          <View className="gap-3" {...(web ? {
            role: 'group', accessibilityLabel: 'Category results', onKeyDown: movePickerFocus,
          } as const : {})}>
            {results.map(({ id, name, choices }) => (
              <View key={id} className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-800">
                <View className="flex-row items-center gap-2 bg-ink-50 px-3 py-2 dark:bg-ink-800">
                  <Ionicons aria-hidden name="shapes-outline" size={15} color={colors.textMuted} accessible={false} />
                  <Text accessibilityRole="header" aria-level={3} className="min-w-0 flex-1 text-sm font-semibold text-ink-700 dark:text-ink-200">{name}</Text>
                </View>
                {choices.map(({ category, limit, suggestion }) => {
                  const detail = !showLimits ? undefined
                    : limit !== undefined ? `${formatMoney(limit)} limit`
                      : suggestion !== undefined ? `${formatMoney(suggestion)} family average` : undefined;
                  return (
                    <Pressable key={category.id} ref={category.id === firstCategoryId ? firstResult : undefined} accessibilityRole="button"
                      accessibilityLabel={[category.name, name, detail].filter(Boolean).join(', ')}
                      onPress={() => select(category)}
                      className="min-h-12 flex-row items-center gap-2 border-t border-ink-100 px-3 py-2 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:border-ink-800 dark:hover:bg-ink-800/60">
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{category.name}</Text>
                        {detail ? <Text className="text-xs tabular-nums text-ink-600 dark:text-ink-300">{detail}</Text> : null}
                      </View>
                      <Ionicons name="chevron-forward" size={15} color={colors.textMuted} accessible={false} aria-hidden />
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>
        ) : <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-600 dark:text-ink-300">
          {groups.length ? 'No categories match that search.' : 'No expense categories are included in Budget.'}
        </Text>}
      </View>
    </BudgetDialog>
  );
}
