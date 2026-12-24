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
import {
  accountDisplayBalance,
  formatMoney,
  reportCurrencyCode,
  type AccountRow,
} from "@mintea/core";

import { accountChoiceLabel, accountTypeLabels, type AccountQualifiers } from "../lib/accountDisambiguation";
import { useBreakpoint } from "../lib/breakpoints";
import { enterPickerResults, movePickerRadioFocus } from "../lib/choiceKeyboard";
import { useTheme } from "../lib/theme";
import { PickerBackdrop, PickerModal, usePickerReturnFocus } from "./PickerModal";
import { DecorativeIcon, IconBadge, Money } from "./ui";

function lastFour(mask: AccountRow["mask"]) {
  return mask?.trim().slice(-4);
}

export function AccountPicker({
  visible,
  accounts,
  qualifiers,
  recordedToday,
  selectedId,
  onSelect,
  onClose,
  onDismiss,
  dismissWithoutAnimation,
  returnFocusRef,
  subtitle = "Where this transaction should live",
}: {
  visible: boolean;
  accounts: AccountRow[];
  qualifiers?: AccountQualifiers;
  recordedToday?: ReadonlySet<string>;
  selectedId?: string | null;
  onSelect: (account: AccountRow) => void;
  onClose: () => void;
  onDismiss?: () => void;
  dismissWithoutAnimation?: boolean;
  returnFocusRef?: RefObject<unknown>;
  subtitle?: string;
}) {
  const { isWide, width, fontScale } = useBreakpoint();
  const { colors } = useTheme();
  const [search, setSearch] = useState("");
  const [panelWidth, setPanelWidth] = useState(0);
  const searchInput = useRef<TextInput>(null);
  const restoreFocus = usePickerReturnFocus(visible, returnFocusRef);
  const web = Platform.OS === "web";
  const stackBalance = (panelWidth || width) / Math.max(1, fontScale) < 400;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return accounts;

    return accounts.filter((account) =>
      [accountChoiceLabel(account, qualifiers), lastFour(account.mask), accountTypeLabels[account.type], reportCurrencyCode(account.currency)]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(term)),
    );
  }, [accounts, qualifiers, search]);

  const close = () => {
    setSearch("");
    onClose();
  };
  // Web releases pointer events before the animated modal releases its focus trap.
  // Dismiss immediately so the editor can keep focus when the user clicks it.
  const animationType = !visible && (web || dismissWithoutAnimation) ? "none" : isWide ? "fade" : "slide";

  return (
    <PickerModal
      surface={isWide ? "bg-ink-950/55" : "bg-ink-50 dark:bg-ink-950"}
      aria-label="Choose an account"
      visible={visible}
      transparent={isWide}
      animationType={animationType}
      onRequestClose={close}
      onDismiss={() => { restoreFocus(); onDismiss?.(); }}
    >
      <View
        className={`flex-1 ${
          isWide
            ? `items-center justify-center p-6 ${Platform.OS === "web" ? "bg-ink-950/55" : ""}`
            : "bg-ink-50 dark:bg-ink-950"
        }`}
      >
        {isWide ? <PickerBackdrop onPress={close} /> : null}

        <View
          accessibilityViewIsModal
          {...(web ? { onKeyDownCapture: enterPickerResults } : {})}
          onLayout={({ nativeEvent }) => setPanelWidth(nativeEvent.layout.width)}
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
              accessibilityLabel="Close account picker"
              className="h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-ink-200 bg-ink-50 hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-800 dark:hover:bg-ink-700"
            >
              <DecorativeIcon name="close" size={20} color={colors.textMuted} />
            </Pressable>
            <View className="min-w-0 flex-1">
              <Text
                accessibilityRole="header"
                aria-level={2}
                className="text-base font-semibold text-ink-900 dark:text-ink-50"
              >
                Choose an account
              </Text>
              <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
                {subtitle}
              </Text>
            </View>
          </View>

          <View className="p-4 pb-3">
            <View className="min-h-12 flex-row items-center gap-2 rounded-xl border border-ink-300 bg-white px-3 focus-within:border-mint-500 focus-within:ring-2 focus-within:ring-mint-500/20 dark:border-ink-700 dark:bg-ink-900">
              <DecorativeIcon name="search" size={18} color={colors.textMuted} />
              <TextInput
                ref={searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="Search accounts"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus={isWide && web}
                accessibilityLabel="Search accounts"
                className="min-h-11 min-w-0 flex-1 py-2 text-base text-ink-900 outline-none dark:text-ink-50"
              />
              {search ? (
                <Pressable
                  onPress={() => {
                    setSearch("");
                    if (web) searchInput.current?.focus();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Clear account search"
                  className="h-12 w-12 shrink-0 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
                >
                  <DecorativeIcon
                    name="close-circle"
                    size={18}
                    color={colors.textMuted}
                  />
                </Pressable>
              ) : null}
            </View>
          </View>

          <FlatList
            data={filtered}
            keyExtractor={(account) => account.id}
            keyboardShouldPersistTaps="handled"
            accessibilityRole="radiogroup"
            accessibilityLabel="Available accounts"
            {...(web ? { onKeyDown: movePickerRadioFocus } : {})}
            contentContainerClassName="px-4 pb-8"
            ListEmptyComponent={
              <View className="items-center px-6 py-12">
                <IconBadge name="search-outline" size={46} tone="neutral" />
                <Text className="mt-3 text-base font-semibold text-ink-900 dark:text-ink-50">
                  No matching accounts
                </Text>
                <Text className="mt-1 text-center text-sm text-ink-500 dark:text-ink-400">
                  Try a name, type, currency or last four digits.
                </Text>
              </View>
            }
            renderItem={({ item: account }) => {
              const selected = selectedId === account.id;
              const { cents } = accountDisplayBalance(account);
              const typeLabel = accountTypeLabels[account.type];
              const label = accountChoiceLabel(account, qualifiers);
              const mask = lastFour(account.mask);
              const currency = reportCurrencyCode(account.currency);
              const balanceLabel = !currency ? "Currency unavailable" : Number.isSafeInteger(cents)
                ? formatMoney(cents, { currency })
                : "Amount outside the supported range";
              const recorded = recordedToday?.has(account.id);
              const status = recorded === undefined ? undefined : recorded ? "Recorded today" : "Needs balance";

              return (
                <Pressable
                  onPress={() => {
                    onSelect(account);
                    close();
                  }}
                  accessibilityRole="radio"
                  accessibilityLabel={[label, typeLabel, mask ? `ending in ${mask}` : null, balanceLabel, status].filter(Boolean).join(", ")}
                  accessibilityState={{ checked: selected }}
                  aria-checked={selected}
                  tabIndex={web ? 0 : undefined}
                  className={`mb-2 min-h-16 flex-row items-start gap-3 rounded-2xl border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 ${
                    selected
                      ? "border-mint-500 bg-mint-50 dark:bg-mint-950/50"
                      : "border-ink-200 bg-white hover:bg-ink-50 active:bg-ink-100 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800"
                  }`}
                >
                  <IconBadge
                    name={
                      account.type === "credit" || account.type === "loan"
                        ? "card-outline"
                        : account.type === "investment"
                          ? "trending-up-outline"
                          : account.type === "real_estate"
                            ? "home-outline"
                            : "wallet-outline"
                    }
                    size={38}
                    tone={selected ? "accent" : "neutral"}
                  />
                  <View className={`min-w-0 flex-1 gap-x-3 gap-y-1 ${stackBalance ? "items-start" : "flex-row flex-wrap items-center justify-between"}`}>
                    <View className={stackBalance ? "max-w-full" : "min-w-[124px] flex-1"}>
                      <Text className={`text-sm web:[overflow-wrap:anywhere] ${selected
                        ? "font-semibold text-mint-700 dark:text-mint-300"
                        : "font-medium text-ink-900 dark:text-ink-50"}`}>
                        {label}
                      </Text>
                      <View className="mt-0.5 flex-row flex-wrap gap-x-2">
                        <Text className="min-w-0 max-w-full text-xs text-ink-600 dark:text-ink-400">{typeLabel}</Text>
                        {mask ? <Text className="shrink-0 text-xs tabular-nums text-ink-600 dark:text-ink-400">••{mask}</Text> : null}
                      </View>
                      {status ? (
                        <Text className={`mt-1 text-xs font-medium ${recorded ? "text-ink-600 dark:text-ink-400" : "text-mint-800 dark:text-mint-200"}`}>
                          {status}
                        </Text>
                      ) : null}
                    </View>
                    <View className={stackBalance ? "max-w-full" : "min-w-0 max-w-[52%] shrink"}>
                      {currency ? (
                        <Money cents={cents} currency={currency} size="sm" className={stackBalance ? "" : "text-right"} />
                      ) : <Text className="text-sm text-ink-600 dark:text-ink-300">{balanceLabel}</Text>}
                    </View>
                  </View>
                  {selected ? <DecorativeIcon name="checkmark" size={18} color={colors.accent} /> : null}
                </Pressable>
              );
            }}
          />
        </View>
      </View>
    </PickerModal>
  );
}
