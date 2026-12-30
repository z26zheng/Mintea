import {
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  FlatList,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { categoryTreeQuery, type CategoryRow, type CategoryTreeNode } from "@mintea/core";

import { useClient } from "../lib/auth";
import { categoryImpact, type CategoryImpactContext } from "../lib/categoryImpact";
import { enterPickerResults, movePickerRadioFocus } from "../lib/choiceKeyboard";
import { useTheme } from "../lib/theme";
import { ErrorNotice, IconBadge, Loading } from "./ui";
import { PickerBackdrop, PickerModal, usePickerLayout, usePickerReturnFocus } from "./PickerModal";

/**
 * Full-screen category chooser. Uses RN's `Modal`, which react-native-web
 * renders as an overlay, so one implementation serves all three platforms.
 */
export function CategoryPicker({
  visible,
  onClose,
  onSelect,
  selectedId,
  title = "Choose a category",
  description,
  targetSummary,
  returnFocusRef,
  excludeTransfers = false,
  expenseOnly = false,
  categoryTree,
  impact,
}: {
  visible: boolean;
  onClose: () => void;
  /** Return false to keep the picker open when a choice has become unavailable. */
  onSelect: (category: CategoryRow) => void | false;
  selectedId?: string | null;
  title?: string;
  description?: string;
  targetSummary?: { name: string; amount: string } | undefined;
  returnFocusRef?: RefObject<unknown>;
  excludeTransfers?: boolean;
  expenseOnly?: boolean;
  categoryTree?: UseQueryResult<CategoryTreeNode[]>;
  impact?: CategoryImpactContext;
}) {
  const client = useClient();
  const { bounds, short, centered, surface, frameClassName, panelClassName } = usePickerLayout(visible);
  const { colors } = useTheme();
  // A refund must render the same snapshot the editor uses to validate a tap.
  // Separate query observers can finish a render apart, losing the first choice.
  const ownTree = useQuery({
    ...categoryTreeQuery(client),
    enabled: visible && !categoryTree,
    subscribed: !categoryTree,
    ...(expenseOnly ? { staleTime: 0 } : {}),
  });
  const tree = categoryTree ?? ownTree;
  const [choiceUnavailable, setChoiceUnavailable] = useState(false);
  const [search, setSearch] = useState("");
  const searchInput = useRef<TextInput>(null);
  const restoreFocus = usePickerReturnFocus(visible, returnFocusRef);
  const preferredType = impact && impact.moneyIn !== impact.moneyOut
    ? (impact.moneyIn ? 'income' : 'expense') : null;

  const groups = useMemo(() => {
    if (!tree.data) return [];
    const term = search.trim().toLowerCase();
    const available = excludeTransfers ? tree.data.filter((group) => group.type !== 'transfer') : tree.data;
    const eligible = expenseOnly ? available.filter((group) => group.type === 'expense').map((group) => ({
      ...group, categories: group.categories.filter((category) => category.system_key !== 'uncategorized'),
    })).filter((group) => group.categories.length > 0) : available;
    if (!term) {
      return preferredType ? [
        ...eligible.filter((group) => group.type === preferredType),
        ...eligible.filter((group) => group.type !== preferredType),
      ] : eligible;
    }
    return eligible
      .map((group) => ({
        ...group,
        categories: group.name.toLowerCase().includes(term) ? group.categories
          : group.categories.filter((category) => category.name.toLowerCase().includes(term)),
      }))
      .filter((group) => group.categories.length > 0);
  }, [tree.data, search, excludeTransfers, expenseOnly, preferredType]);

  const close = () => {
    setChoiceUnavailable(false);
    setSearch("");
    onClose();
  };

  return (
    <PickerModal
      surface={surface}
      aria-label={title}
      visible={visible}
      animationType={centered ? "fade" : "slide"}
      transparent
      onRequestClose={close}
      onDismiss={restoreFocus}
    >
      <View className={frameClassName} style={bounds}>
        {centered ? <PickerBackdrop onPress={close} /> : null}

        <View
          accessibilityViewIsModal
          {...(Platform.OS === "web" ? { onKeyDownCapture: enterPickerResults } : {})}
          className={panelClassName}
        >
          <View className={`shrink-0 flex-row items-center gap-3 border-b border-ink-200 bg-white px-4 dark:border-ink-800 dark:bg-ink-900 ${
            short ? "py-1.5" : "min-h-16 py-2.5"
          }`}>
            <Pressable
              onPress={close}
              accessibilityRole="button"
              accessibilityLabel="Close category picker"
              className={`shrink-0 items-center justify-center rounded-xl border border-ink-200 bg-ink-50 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-800 dark:hover:bg-ink-700 ${
                short ? "h-[48px] w-[48px]" : "h-12 w-12"
              }`}
            >
              <Ionicons name="close" size={20} color={colors.textMuted} accessible={false} aria-hidden />
            </Pressable>
            <View className="min-w-0 flex-1">
              <Text
                accessibilityRole="header"
                aria-level={2}
                className="text-base font-semibold text-ink-900 dark:text-ink-50"
              >
                {title}
              </Text>
              {visible && targetSummary ? (
                <View className="mt-1 min-w-0 flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <Text accessibilityLabel={targetSummary.name} numberOfLines={1}
                    className="min-w-0 max-w-full shrink text-sm font-medium text-ink-900 dark:text-ink-50">
                    {targetSummary.name}
                  </Text>
                  <Text className="max-w-full text-sm font-semibold tabular-nums text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">
                    {targetSummary.amount}
                  </Text>
                </View>
              ) : null}
              <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                {description ?? (excludeTransfers ? "Transfers can’t be used for a split." : "Used in reports, rules, and transaction review")}
              </Text>
            </View>
          </View>

          <View className={short ? "shrink-0 px-4 py-2" : "shrink-0 p-4 pb-3"}>
            <View className={`flex-row items-center gap-2 rounded-xl border border-ink-300 bg-white px-3 focus-within:border-mint-500 focus-within:ring-2 focus-within:ring-mint-500/20 dark:border-ink-700 dark:bg-ink-900 ${
              short ? "min-h-[48px]" : "min-h-12"
            }`}>
              <Ionicons name="search" size={18} color={colors.textMuted} accessible={false} aria-hidden />
              <TextInput
                ref={searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="Search categories"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus={centered && Platform.OS === "web"}
                accessibilityLabel="Search categories"
                className={`min-w-0 flex-1 text-base text-ink-900 outline-none dark:text-ink-50 ${
                  short ? "min-h-[44px] py-1" : "min-h-11 py-2"
                }`}
              />
              {search ? (
                <Pressable
                  onPress={() => {
                    setSearch("");
                    if (Platform.OS === "web") searchInput.current?.focus();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Clear category search"
                  className={`shrink-0 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${
                    short ? "h-[48px] w-[48px]" : "h-12 w-12"
                  }`}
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
          </View>

          {choiceUnavailable ? (
            <Text accessibilityRole="alert" className="px-4 pb-2 text-sm text-ink-700 dark:text-ink-200">
              That choice is no longer available. Check the list and try again.
            </Text>
          ) : null}
          {expenseOnly && tree.isPaused ? (
            <View className="p-4"><ErrorNotice message="Reconnect to check expense categories." /></View>
          ) : tree.isPending || (expenseOnly && (tree.isFetching || tree.isPlaceholderData)) ? (
            <Loading />
          ) : tree.isError ? (
            <View className="p-4">
              <ErrorNotice message="Could not load categories." onRetry={() => { void tree.refetch(); }} />
            </View>
          ) : (
            <FlatList
              className="min-h-0 grow shrink"
              data={groups}
              keyExtractor={(group) => group.id}
              keyboardShouldPersistTaps="handled"
              accessibilityRole="radiogroup"
              accessibilityLabel="Available categories"
              {...(Platform.OS === "web" ? { onKeyDown: movePickerRadioFocus } : {})}
              contentContainerClassName="px-4 pb-8"
              ListEmptyComponent={
                <View className="items-center px-6 py-12">
                  <IconBadge name="search-outline" size={46} tone="neutral" />
                  <Text className="mt-3 text-base font-semibold text-ink-900 dark:text-ink-50">
                    No matching categories
                  </Text>
                  <Text className="mt-1 text-center text-sm text-ink-500 dark:text-ink-400">
                    Try another category or group name.
                  </Text>
                </View>
              }
              renderItem={({ item: group }) => {
                const choices = group.categories.map((category) => ({
                  category,
                  detail: impact ? categoryImpact(category, group.type, impact) : null,
                }));
                const firstDetail = choices[0]?.detail;
                // A common note is scoped to this group. Each choice still speaks its own consequence.
                const sharedDetail = firstDetail && choices.length > 1 && choices.every(({ detail }) => detail === firstDetail)
                  ? firstDetail : null;
                return (
                  <View>
                    <Text accessibilityRole="header" aria-level={3}
                      className="px-1 pb-2 pt-5 text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                      {group.name}
                    </Text>

                    {sharedDetail ? (
                      <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                        className="px-1 pb-3 text-xs leading-4 text-ink-600 dark:text-ink-300">
                        {sharedDetail}
                      </Text>
                    ) : null}

                    {choices.map(({ category, detail }) => {
                      const active = category.id === selectedId;

                      return (
                        <Pressable
                          key={category.id}
                          onPress={() => {
                            if (onSelect(category) === false) {
                              setChoiceUnavailable(true);
                              return;
                            }
                            close();
                          }}
                          accessibilityRole="radio"
                          accessibilityLabel={detail ? `${category.name}. ${detail}` : category.name}
                          accessibilityState={{ checked: active }}
                          aria-checked={active}
                          tabIndex={Platform.OS === "web" ? 0 : undefined}
                          className={`mb-2 min-h-14 flex-row items-center gap-3 rounded-xl border px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${
                            active
                              ? "border-mint-500 bg-mint-50 dark:bg-mint-950/50"
                              : "border-ink-200 bg-white hover:bg-ink-50 active:bg-ink-100 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800"
                          }`}
                        >
                          <View className="h-9 w-9 items-center justify-center rounded-xl bg-ink-100 dark:bg-ink-800">
                            <Text className="text-lg">{category.icon}</Text>
                          </View>
                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text className={`text-sm ${active ? "font-semibold text-mint-700 dark:text-mint-300"
                              : "font-medium text-ink-900 dark:text-ink-50"}`}>
                              {category.name}
                            </Text>
                            {detail && !sharedDetail ? <Text className="text-xs leading-4 text-ink-600 dark:text-ink-300">{detail}</Text> : null}
                          </View>
                          {active ? (
                            <View className="h-6 w-6 items-center justify-center rounded-full bg-mint-600">
                              <Ionicons
                                accessible={false} aria-hidden
                                name="checkmark"
                                size={15}
                                color="#FFFFFF"
                              />
                            </View>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                );
              }}
            />
          )}
        </View>
      </View>
    </PickerModal>
  );
}
