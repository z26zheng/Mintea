import { forwardRef, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  SectionList,
  Text,
  TextInput,
  View,
  type View as NativeView,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { SceneModal } from './SceneModal';
import { PickerBackdrop } from './PickerModal';
import { movePickerRadioFocus } from '../lib/choiceKeyboard';
import { useTheme } from '../lib/theme';
import { DecorativeIcon, Field } from './ui';

/**
 * Filter controls for the transaction list.
 *
 * Every filter is a chip that summarises its own state and opens a sheet. The
 * previous design rendered one chip per account inline, which for a household
 * with 45 accounts buried the list under several screens of chips.
 */

export const FilterChip = forwardRef<
  NativeView,
  {
    label: string;
    active: boolean;
    onPress: () => void;
    showChevron?: boolean;
    testID?: string;
  }
>(function FilterChip(
  { label, active, onPress, showChevron = true, testID },
  ref,
) {
  const { colors } = useTheme();
  return (
    <Pressable
      ref={ref}
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      aria-pressed={active}
      hitSlop={{ top: 2, bottom: 2 }}
      className={`min-h-11 min-w-11 max-w-[240px] shrink-0 flex-row items-center gap-1.5 rounded-xl border px-3 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${
        active
          ? 'border-mint-200 bg-mint-100 dark:border-mint-800 dark:bg-mint-950'
          : 'border-ink-200 bg-white hover:border-mint-300 hover:bg-mint-50 dark:border-ink-800 dark:bg-ink-900 dark:hover:border-mint-800 dark:hover:bg-ink-800'
      }`}
    >
      {!showChevron ? <DecorativeIcon name={active ? 'checkbox' : 'square-outline'} size={17} color={active ? colors.accent : colors.textMuted} /> : null}
      <Text
        className={`min-w-0 shrink text-xs font-semibold web:[overflow-wrap:anywhere] sm:text-sm ${
          active ? 'text-mint-900 dark:text-mint-200' : 'text-ink-700 dark:text-ink-300'
        }`}
      >
        {label}
      </Text>
      {showChevron ? (
        <DecorativeIcon
          name="chevron-down"
          size={13}
          color={active ? colors.accent : colors.textMuted}
        />
      ) : null}
    </Pressable>
  );
});

type FocusableFilterControl = { focus: () => void };

export function useFilterInitialFocus(
  visible: boolean,
  initial: RefObject<FocusableFilterControl | null> | undefined,
  fallback: RefObject<FocusableFilterControl | null>,
) {
  const frame = useRef<number | null>(null);
  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, [visible]);

  return () => {
    if (Platform.OS !== 'web' || !visible) return;
    // RNW activates the focus trap after its onShow callback.
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      (initial?.current ?? fallback.current)?.focus();
    });
  };
}

/** Modal shell shared by every filter sheet. */
function Sheet({
  visible,
  title,
  onClose,
  onDismiss,
  onReset,
  bounded = false,
  initialFocus,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  onDismiss?: () => void;
  onReset?: () => void;
  bounded?: boolean;
  initialFocus?: RefObject<FocusableFilterControl | null>;
  children: ReactNode;
}) {
  const native = Platform.OS !== 'web';
  const closeButton = useRef<NativeView>(null);
  const focus = useFilterInitialFocus(visible, initialFocus, closeButton);
  const content = (
    <View accessibilityViewIsModal className={bounded ? 'min-h-0 shrink' : 'flex-1 bg-ink-50 dark:bg-ink-950'}>
      <View className="min-h-14 shrink-0 flex-row items-center justify-between gap-2 border-b border-ink-200 px-4 py-1 dark:border-ink-800">
        {!bounded || onReset ? <Pressable onPress={onReset} disabled={!onReset}
          className="min-h-11 min-w-11 max-w-[30%] justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300"
          aria-hidden={!onReset}
          accessibilityElementsHidden={!onReset}
          importantForAccessibility={native && !onReset ? 'no-hide-descendants' : undefined}
          accessibilityRole="button" accessibilityLabel={`Reset ${title} filter`}>
          <Text className={`text-base ${onReset ? 'text-ink-500 dark:text-ink-400' : 'text-transparent'}`}>
            Reset
          </Text>
        </Pressable> : null}

        <Text accessibilityRole="header" aria-level={2}
          className={`min-w-0 flex-1 font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${bounded ? 'text-lg' : 'text-center text-base'}`}>
          {title}
        </Text>

        <Pressable ref={closeButton} onPress={onClose} accessibilityRole="button" accessibilityLabel={`Close ${title} filter`}
          className={`min-h-11 min-w-11 max-w-[30%] items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300 ${bounded ? 'bg-ink-100 px-3 dark:bg-ink-800' : ''}`}>
          <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">
            Done
          </Text>
        </Pressable>
      </View>

      <View className={`min-h-0 w-full max-w-3xl self-center ${bounded ? 'shrink' : 'flex-1'}`}>{children}</View>
    </View>
  );
  const surface = 'max-h-[82%] w-full max-w-xl shrink self-center overflow-hidden rounded-t-3xl border border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900';
  const compact = bounded ? (
    <View className="flex-1 justify-end">
      <PickerBackdrop onPress={onClose} className="absolute inset-0 bg-ink-950/45" />
      {native ? <SafeAreaView edges={['left', 'right', 'bottom']} className={surface}>{content}</SafeAreaView>
        : <View className={`${surface} web:pb-[env(safe-area-inset-bottom)]`}>{content}</View>}
    </View>
  ) : null;
  return (
    <SceneModal visible={visible} animationType="slide" transparent={bounded}
      statusBarTranslucent={bounded} navigationBarTranslucent={bounded} accessibilityLabel={`${title} filter`}
      onRequestClose={onClose} onDismiss={onDismiss} onShow={initialFocus ? focus : undefined}>
      {native ? (
        <SafeAreaProvider>
          {compact ?? <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950">
            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
              {content}
            </KeyboardAvoidingView>
          </SafeAreaView>}
        </SafeAreaProvider>
      ) : compact ?? content}
    </SceneModal>
  );
}

export type SelectOption = {
  id: string;
  label: string;
  sublabel?: string;
  /** Section heading; options sharing a group are listed together. */
  group?: string;
  /** Colour dot shown before the label, so tags read the same here as on a row. */
  swatch?: string;
};

/**
 * Searchable multi-select. Selecting nothing means "no filter" rather than
 * "match nothing", which is what makes an empty state safe to leave.
 */
export function MultiSelectSheet({
  visible,
  title,
  options,
  selected,
  onChange,
  onClose,
  searchPlaceholder = 'Search',
}: {
  visible: boolean;
  title: string;
  options: SelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  onClose: () => void;
  searchPlaceholder?: string;
}) {
  const { colors } = useTheme();
  const [search, setSearch] = useState('');

  const sections = useMemo(() => {
    const term = search.trim().toLowerCase();
    const matching = term
      ? options.filter(
          (option) =>
            option.label.toLowerCase().includes(term) ||
            option.sublabel?.toLowerCase().includes(term),
        )
      : options;

    const byGroup = new Map<string, SelectOption[]>();
    for (const option of matching) {
      const key = option.group ?? '';
      const bucket = byGroup.get(key);
      if (bucket) bucket.push(option);
      else byGroup.set(key, [option]);
    }

    return [...byGroup.entries()].map(([group, data]) => ({ title: group, data }));
  }, [options, search]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggle = (id: string) => {
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange([...next]);
  };

  return (
    <Sheet
      visible={visible}
      title={title}
      onClose={onClose}
      onReset={selected.length > 0 ? () => onChange([]) : undefined}
    >
      <View className="px-4 py-3">
        <View className="flex-row items-center bg-white dark:bg-ink-900 border border-ink-300 dark:border-ink-700 rounded-xl min-h-11 px-3 gap-2 focus-within:border-mint-600 focus-within:ring-2 focus-within:ring-mint-600/30">
          <DecorativeIcon name="search" size={18} color={colors.textMuted} />
          <TextInput
            accessibilityLabel={searchPlaceholder}
            value={search}
            onChangeText={setSearch}
            placeholder={searchPlaceholder}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            className="min-h-11 min-w-0 flex-1 text-base text-ink-900 dark:text-ink-50"
          />
        </View>
      </View>

      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        stickySectionHeadersEnabled={false}
        contentContainerClassName="pb-16"
        renderSectionHeader={({ section }) =>
          section.title ? (
            <Text className="text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400 px-4 pt-5 pb-1.5">
              {section.title}
            </Text>
          ) : null
        }
        ListEmptyComponent={
          // "Nothing matches" is only true if the user actually searched;
          // with no options at all it reads as a broken search for "".
          <Text className="text-sm text-ink-500 dark:text-ink-400 p-4">
            {options.length === 0
              ? `No ${title.toLowerCase()} yet.`
              : `Nothing matches "${search.trim()}".`}
          </Text>
        }
        renderItem={({ item }) => {
          const checked = selectedSet.has(item.id);

          return (
            <Pressable
              onPress={() => toggle(item.id)}
              accessibilityRole="checkbox"
              accessibilityLabel={item.sublabel ? `${item.label}, ${item.sublabel}` : item.label}
              accessibilityState={{ checked }}
              aria-checked={checked}
              className="min-h-11 flex-row items-center gap-3 px-4 py-3 active:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-700 dark:active:bg-ink-800 dark:focus-visible:ring-mint-300"
            >
              <View
                className={`w-5 h-5 shrink-0 rounded-md border-2 items-center justify-center ${
                  checked
                    ? 'bg-mint-600 border-mint-600'
                    : 'border-ink-300 dark:border-ink-600'
                }`}
              >
                {checked ? (
                  <DecorativeIcon name="checkmark" size={13} color="#FFFFFF" />
                ) : null}
              </View>

              {item.swatch ? (
                <View
                  style={{ backgroundColor: item.swatch }}
                  className="w-2.5 h-2.5 shrink-0 rounded-full" aria-hidden
                />
              ) : null}

              <View className="flex-1 min-w-0">
                <Text
                  className="text-base text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]"
                >
                  {item.label}
                </Text>
                {item.sublabel ? (
                  <Text
                    className="text-sm text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]"
                  >
                    {item.sublabel}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        }}
      />
    </Sheet>
  );
}

export type FilterChoiceOption<T extends string> = { value: T; label: string; description?: string };

export function FilterChoiceList<T extends string>({
  title,
  options,
  value,
  onSelect,
  initialFocus,
  compact = false,
  desktop = false,
}: {
  title: string;
  options: FilterChoiceOption<T>[];
  value: T;
  onSelect: (next: T) => void;
  initialFocus: RefObject<NativeView | null>;
  compact?: boolean;
  desktop?: boolean;
}) {
  const { colors } = useTheme();
  const web = Platform.OS === 'web';
  const [focused, setFocused] = useState<T>();
  const first = options.find((option) => option.value === value) ?? options[0];
  const tabStop = options.some((option) => option.value === focused) ? focused : first?.value;

  return (
    <ScrollView
      style={compact ? { flexGrow: 0, flexShrink: 1 } : undefined}
      keyboardShouldPersistTaps="handled"
      contentContainerClassName={compact ? 'p-2' : 'pb-16'}
    >
      <View accessibilityRole="radiogroup" accessibilityLabel={title}
        {...(web ? { onKeyDown: movePickerRadioFocus } : {})}>
        {options.map((option) => {
          const checked = option.value === value;
          return (
            <Pressable
              key={option.value}
              ref={option === first ? initialFocus : undefined}
              onPress={() => onSelect(option.value)}
              accessibilityRole="radio"
              accessibilityLabel={option.description ? `${option.label}, ${option.description}` : option.label}
              accessibilityState={{ checked }}
              aria-checked={checked}
              {...(web ? { tabIndex: option.value === tabStop ? 0 : -1, onFocus: () => setFocused(option.value) } : {})}
              className={`min-h-11 flex-row items-center gap-3 px-3 py-2.5 ${compact ? 'rounded-xl' : 'mx-1 rounded-lg'} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300 ${checked
                ? 'bg-mint-50 dark:bg-mint-950'
                : 'hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 dark:active:bg-ink-800'}`}
            >
              <View className="min-w-0 flex-1">
                <Text className={`${desktop ? 'text-sm' : 'text-base'} web:[overflow-wrap:anywhere] ${checked
                  ? 'font-semibold text-mint-800 dark:text-mint-200'
                  : 'text-ink-900 dark:text-ink-50'}`}>
                  {option.label}
                </Text>
                {option.description ? (
                  <Text className={`mt-0.5 ${desktop ? 'text-xs' : 'text-sm'} text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]`}>
                    {option.description}
                  </Text>
                ) : null}
              </View>
              {checked ? <DecorativeIcon name="checkmark" size={18} color={colors.accent} /> : null}
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

/** Single-choice sheet, for mutually exclusive filters like direction. */
export function ChoiceSheet<T extends string>({
  visible,
  title,
  options,
  value,
  onChange,
  onClose,
  onDismiss,
}: {
  visible: boolean;
  title: string;
  options: FilterChoiceOption<T>[];
  value: T;
  onChange: (next: T) => void;
  onClose: () => void;
  onDismiss?: () => void;
}) {
  const bounded = options.length > 0 && options.length <= 8;
  const initialFocus = useRef<NativeView>(null);
  return (
    <Sheet visible={visible} title={title} onClose={onClose} onDismiss={onDismiss} bounded={bounded} initialFocus={initialFocus}>
      <FilterChoiceList title={title} options={options} value={value} initialFocus={initialFocus} compact={bounded}
        onSelect={(next) => { onChange(next); onClose(); }} />
    </Sheet>
  );
}

/** Min/max amount, matched on magnitude so it covers income and spending. */
export function AmountSheet({
  visible,
  min,
  max,
  onChange,
  onClose,
}: {
  visible: boolean;
  min: string;
  max: string;
  onChange: (next: { min: string; max: string }) => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      visible={visible}
      title="Amount"
      onClose={onClose}
      onReset={min || max ? () => onChange({ min: '', max: '' }) : undefined}
    >
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="p-4">
        <View className="gap-3 sm:flex-row">
          <Field label="At least" value={min} onChangeText={(value) => onChange({ min: value, max })}
            placeholder="0.00" keyboardType="decimal-pad" inputMode="decimal" className="min-w-0 sm:flex-1" />
          <Field label="At most" value={max} onChangeText={(value) => onChange({ min, max: value })}
            placeholder="Any" keyboardType="decimal-pad" inputMode="decimal" className="min-w-0 sm:flex-1" />
        </View>

        <Text className="text-xs text-ink-400 dark:text-ink-500 mt-3 leading-5">
          Matched on size, ignoring direction — "at least 20" finds both a $20
          expense and $20 of income.
        </Text>
      </ScrollView>
    </Sheet>
  );
}
