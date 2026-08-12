import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  FlatList,
  Modal,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { categoryTreeQuery, type CategoryRow } from "@mintea/core";

import { useClient } from "../lib/auth";
import { useBreakpoint } from "../lib/breakpoints";
import { useTheme } from "../lib/theme";
import { IconBadge, Loading } from "./ui";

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
  returnFocusRef,
}: {
  visible: boolean;
  onClose: () => void;
  onSelect: (category: CategoryRow) => void;
  selectedId?: string | null;
  title?: string;
  returnFocusRef?: RefObject<unknown>;
}) {
  const client = useClient();
  const { isWide } = useBreakpoint();
  const { colors } = useTheme();
  const tree = useQuery({ ...categoryTreeQuery(client), enabled: visible });
  const [search, setSearch] = useState("");
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  const groups = useMemo(() => {
    if (!tree.data) return [];
    const term = search.trim().toLowerCase();
    if (!term) return tree.data;

    return tree.data
      .map((group) => ({
        ...group,
        categories: group.categories.filter((category) =>
          category.name.toLowerCase().includes(term),
        ),
      }))
      .filter((group) => group.categories.length > 0);
  }, [tree.data, search]);

  const restoreFocus = useCallback(() => {
    if (Platform.OS === "web") {
      const explicitTarget = returnFocusRef?.current as {
        focus?: () => void;
      } | null;
      const target =
        typeof explicitTarget?.focus === "function"
          ? explicitTarget
          : lastFocusedRef.current;
      requestAnimationFrame(() => target?.focus?.());
    }
  }, [returnFocusRef]);

  const close = () => {
    setSearch("");
    onClose();
    restoreFocus();
  };

  useEffect(() => {
    if (visible || Platform.OS !== "web") return;

    const rememberFocus = (event: FocusEvent) => {
      if (
        event.target instanceof HTMLElement &&
        !event.target.closest('[role="dialog"], [aria-modal="true"]')
      ) {
        lastFocusedRef.current = event.target;
      }
    };

    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
    ) {
      lastFocusedRef.current = document.activeElement;
    }

    document.addEventListener("focus", rememberFocus, true);
    return () => document.removeEventListener("focus", rememberFocus, true);
  }, [visible]);

  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setSearch("");
      onClose();
      restoreFocus();
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, restoreFocus, visible]);

  return (
    <Modal
      visible={visible}
      animationType={isWide ? "fade" : "slide"}
      transparent={isWide}
      onRequestClose={close}
    >
      <View
        className={`flex-1 ${
          isWide
            ? "items-center justify-center bg-ink-950/55 p-6"
            : "bg-ink-50 dark:bg-ink-950"
        }`}
      >
        {isWide ? (
          <Pressable
            onPress={close}
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="absolute inset-0"
          />
        ) : null}

        <View
          accessibilityViewIsModal
          className={`w-full overflow-hidden bg-ink-50 dark:bg-ink-950 ${
            isWide
              ? "max-h-[720px] max-w-xl rounded-3xl border border-ink-200 shadow-2xl dark:border-ink-800"
              : "flex-1"
          }`}
        >
          <View className="min-h-16 flex-row items-center gap-3 border-b border-ink-200 bg-white px-4 py-2.5 dark:border-ink-800 dark:bg-ink-900">
            <Pressable
              onPress={close}
              accessibilityRole="button"
              accessibilityLabel="Close category picker"
              className="h-10 w-10 items-center justify-center rounded-xl border border-ink-200 bg-ink-50 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-800 dark:hover:bg-ink-700"
            >
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </Pressable>
            <View className="min-w-0 flex-1">
              <Text
                accessibilityRole="header"
                className="text-base font-semibold text-ink-900 dark:text-ink-50"
              >
                {title}
              </Text>
              <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                Used in reports, rules, and transaction review
              </Text>
            </View>
          </View>

          <View className="p-4 pb-3">
            <View className="h-12 flex-row items-center gap-2 rounded-xl border border-ink-300 bg-white px-3 focus-within:border-mint-500 focus-within:ring-2 focus-within:ring-mint-500/20 dark:border-ink-700 dark:bg-ink-900">
              <Ionicons name="search" size={18} color={colors.textMuted} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                onKeyPress={(event) => {
                  if (event.nativeEvent.key === "Escape") close();
                }}
                placeholder="Search categories"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus={isWide}
                accessibilityLabel="Search categories"
                className="min-w-0 flex-1 text-base text-ink-900 outline-none dark:text-ink-50"
              />
              {search ? (
                <Pressable
                  onPress={() => setSearch("")}
                  accessibilityRole="button"
                  accessibilityLabel="Clear category search"
                  className="h-9 w-9 items-center justify-center rounded-lg"
                >
                  <Ionicons
                    name="close-circle"
                    size={18}
                    color={colors.textMuted}
                  />
                </Pressable>
              ) : null}
            </View>
          </View>

          {tree.isPending ? (
            <Loading />
          ) : (
            <FlatList
              data={groups}
              keyExtractor={(group) => group.id}
              keyboardShouldPersistTaps="handled"
              accessibilityRole="radiogroup"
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
              renderItem={({ item: group }) => (
                <View>
                  <Text className="px-1 pb-2 pt-5 text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                    {group.name}
                  </Text>

                  {group.categories.map((category) => {
                    const active = category.id === selectedId;

                    return (
                      <Pressable
                        key={category.id}
                        onPress={() => {
                          onSelect(category);
                          close();
                        }}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active }}
                        aria-checked={active}
                        className={`mb-2 min-h-14 flex-row items-center gap-3 rounded-xl border px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${
                          active
                            ? "border-mint-500 bg-mint-50 dark:bg-mint-950/50"
                            : "border-ink-200 bg-white hover:bg-ink-50 active:bg-ink-100 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800"
                        }`}
                      >
                        <View className="h-9 w-9 items-center justify-center rounded-xl bg-ink-100 dark:bg-ink-800">
                          <Text className="text-lg">{category.icon}</Text>
                        </View>
                        <Text
                          className={`min-w-0 flex-1 text-sm ${
                            active
                              ? "font-semibold text-mint-700 dark:text-mint-300"
                              : "font-medium text-ink-900 dark:text-ink-50"
                          }`}
                        >
                          {category.name}
                        </Text>
                        {active ? (
                          <View className="h-6 w-6 items-center justify-center rounded-full bg-mint-600">
                            <Ionicons
                              name="checkmark"
                              size={15}
                              color={colors.onAccent}
                            />
                          </View>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              )}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}
