import { useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { SceneModal } from './SceneModal';
import { useTheme } from '../lib/theme';
import { FilterChoiceList, useFilterInitialFocus, type FilterChoiceOption, type SelectOption } from './FilterSheet';
import { PickerBackdrop } from './PickerModal';
import { DecorativeIcon } from './ui';

export type FilterAnchor = {
  x: number;
  y: number;
  width: number;
  height: number;
};

function DropdownShell({
  visible,
  title,
  anchor,
  width,
  height,
  onClose,
  onReset,
  initialFocus,
  compact = false,
  children,
}: {
  visible: boolean;
  title: string;
  anchor: FilterAnchor | null;
  width: number;
  height: number;
  onClose: () => void;
  onReset?: () => void;
  initialFocus: RefObject<{ focus: () => void } | null>;
  compact?: boolean;
  children: ReactNode;
}) {
  const viewport = useWindowDimensions();

  const { colors } = useTheme();
  const closeButton = useRef<View>(null);
  const open = visible && anchor !== null;
  const focus = useFilterInitialFocus(open, initialFocus, closeButton);

  if (!visible || !anchor) return null;

  const panelWidth = Math.min(width, viewport.width - 32);
  const left = Math.min(
    Math.max(16, anchor.x),
    viewport.width - panelWidth - 16,
  );
  const below = anchor.y + anchor.height + 8;
  const belowSpace = viewport.height - below - 16;
  const aboveSpace = anchor.y - 24;
  const openAbove = belowSpace < Math.min(220, height) && aboveSpace > belowSpace;
  const panelHeight = Math.min(height, Math.max(120, openAbove ? aboveSpace : belowSpace));
  const vertical = openAbove ? { bottom: viewport.height - anchor.y + 8 } : { top: below };

  return (
    <SceneModal
      visible
      transparent
      animationType="fade"
      accessibilityLabel={`${title} filter`}
      onRequestClose={onClose}
      onShow={focus}
    >
      <View
        style={[StyleSheet.absoluteFill, { pointerEvents: 'box-none' }]}
      >
        <PickerBackdrop onPress={onClose} />

        <View
          testID={`desktop-filter-dropdown-${title.toLowerCase().replaceAll(' ', '-')}`}
          accessibilityViewIsModal
          className="absolute overflow-hidden rounded-2xl border border-ink-200 bg-white shadow-xl dark:border-ink-700 dark:bg-ink-900"
          style={{
            left,
            ...vertical,
            width: panelWidth,
            ...(compact ? { maxHeight: panelHeight } : { height: panelHeight }),
            elevation: 16,
          }}
        >
          <View className="min-h-12 shrink-0 flex-row items-center gap-2 border-b border-ink-200 pl-4 pr-1 dark:border-ink-700">
            <Text accessibilityRole="header" aria-level={2} className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
              {title}
            </Text>

            {onReset ? (
              <Pressable
                onPress={onReset}
                accessibilityRole="button"
                accessibilityLabel={`Clear ${title} filter`}
                className="min-h-11 min-w-11 max-w-[35%] justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:focus-visible:ring-mint-300"
              >
                <Text className="text-sm font-semibold text-mint-600 dark:text-mint-400">
                  Clear
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              ref={closeButton}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={`Close ${title} filter`}
              className="min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300"
            >
              <DecorativeIcon name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </View>

          <View className={`min-h-0 ${compact ? 'shrink' : 'flex-1'}`}>{children}</View>
        </View>
      </View>
    </SceneModal>
  );
}

function MultiSelectOptions({
  options,
  selected,
  onChange,
  searchPlaceholder,
  emptyLabel,
  searchInput,
}: {
  options: SelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  searchPlaceholder: string;
  /** Shown when there is nothing to filter by at all. */
  emptyLabel: string;
  searchInput: RefObject<TextInput | null>;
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

    return [...byGroup.entries()].map(([group, data]) => ({
      title: group,
      data,
    }));
  }, [options, search]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggle = (id: string) => {
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange([...next]);
  };

  return (
    <View className="min-h-0 flex-1">
      <View className="shrink-0 px-3 py-3">
        <View className="min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-300 bg-ink-50 px-3 focus-within:border-mint-600 focus-within:ring-2 focus-within:ring-mint-600/30 dark:border-ink-700 dark:bg-ink-950">
          <DecorativeIcon name="search" size={17} color={colors.textMuted} />
          <TextInput
            ref={searchInput}
            accessibilityLabel={searchPlaceholder}
            value={search}
            onChangeText={setSearch}
            placeholder={searchPlaceholder}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            className="min-h-11 min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-50"
          />
        </View>
      </View>

      <SectionList
        className="min-h-0 flex-1"
        sections={sections}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        stickySectionHeadersEnabled={false}
        contentContainerClassName="pb-3"
        renderSectionHeader={({ section }) =>
          section.title ? (
            <Text className="px-4 pb-1.5 pt-3 text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
              {section.title}
            </Text>
          ) : null
        }
        ListEmptyComponent={
          // "Nothing matches" is only true if the user actually searched;
          // with no options at all it reads as a broken search for "".
          <Text className="p-4 text-sm text-ink-500 dark:text-ink-400">
            {options.length === 0
              ? emptyLabel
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
              className="min-h-11 flex-row items-center gap-3 px-4 py-2.5 hover:bg-ink-50 active:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-700 dark:hover:bg-ink-800 dark:active:bg-ink-800 dark:focus-visible:ring-mint-300"
            >
              <View
                className={`h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 ${
                  checked
                    ? 'border-mint-600 bg-mint-600'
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
                  className="h-2.5 w-2.5 shrink-0 rounded-full" aria-hidden
                />
              ) : null}

              <View className="min-w-0 flex-1">
                <Text
                  className="text-sm text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]"
                >
                  {item.label}
                </Text>
                {item.sublabel ? (
                  <Text
                    className="text-xs text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]"
                  >
                    {item.sublabel}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

export function DesktopMultiSelectDropdown({
  visible,
  title,
  anchor,
  options,
  selected,
  onChange,
  onClose,
  searchPlaceholder = 'Search',
}: {
  visible: boolean;
  title: string;
  anchor: FilterAnchor | null;
  options: SelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  onClose: () => void;
  searchPlaceholder?: string;
}) {
  const searchInput = useRef<TextInput>(null);
  // Size to the content so a four-tag list isn't a mostly empty 480px panel,
  // but measure the *unfiltered* options so the panel doesn't resize under the
  // cursor while the user types in the search box.
  const height = useMemo(() => {
    const groupHeaders = new Set(
      options.map((option) => option.group).filter(Boolean),
    ).size;
    const rowHeight = options.some((option) => option.sublabel) ? 56 : 40;
    const HEADER = 48;
    const SEARCH = 64;
    const LIST_PADDING = 12;

    return Math.min(
      480,
      Math.max(
        220,
        HEADER +
          SEARCH +
          LIST_PADDING +
          groupHeaders * 34 +
          options.length * rowHeight,
      ),
    );
  }, [options]);

  return (
    <DropdownShell
      visible={visible}
      title={title}
      anchor={anchor}
      width={380}
      height={height}
      initialFocus={searchInput}
      onClose={onClose}
      onReset={selected.length > 0 ? () => onChange([]) : undefined}
    >
      <MultiSelectOptions
        options={options}
        selected={selected}
        onChange={onChange}
        searchPlaceholder={searchPlaceholder}
        searchInput={searchInput}
        emptyLabel={`No ${title.toLowerCase()} yet.`}
      />
    </DropdownShell>
  );
}

export function DesktopChoiceDropdown<T extends string>({
  visible,
  title,
  anchor,
  options,
  value,
  onChange,
  onClose,
}: {
  visible: boolean;
  title: string;
  anchor: FilterAnchor | null;
  options: FilterChoiceOption<T>[];
  value: T;
  onChange: (next: T) => void;
  onClose: () => void;
}) {
  const initialFocus = useRef<View>(null);
  return (
    <DropdownShell
      visible={visible}
      title={title}
      anchor={anchor}
      width={300}
      height={420}
      compact
      initialFocus={initialFocus}
      onClose={onClose}
    >
      <FilterChoiceList title={title} options={options} value={value} initialFocus={initialFocus} compact desktop
        onSelect={(next) => { onChange(next); onClose(); }} />
    </DropdownShell>
  );
}

export function DesktopAmountDropdown({
  visible,
  anchor,
  min,
  max,
  onChange,
  onClose,
}: {
  visible: boolean;
  anchor: FilterAnchor | null;
  min: string;
  max: string;
  onChange: (next: { min: string; max: string }) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const firstInput = useRef<TextInput>(null);

  return (
    <DropdownShell
      visible={visible}
      title="Amount"
      anchor={anchor}
      width={360}
      height={196}
      initialFocus={firstInput}
      onClose={onClose}
      onReset={min || max ? () => onChange({ min: '', max: '' }) : undefined}
    >
      <View className="flex-1 p-4">
        <View className="flex-row items-end gap-3">
          <View className="flex-1">
            <Text className="mb-1.5 text-xs font-medium text-ink-600 dark:text-ink-300">
              At least
            </Text>
            <TextInput
              ref={firstInput}
              accessibilityLabel="At least"
              value={min}
              onChangeText={(nextMin) => onChange({ min: nextMin, max })}
              placeholder="0.00"
              placeholderTextColor={colors.textMuted}
              keyboardType="decimal-pad"
              inputMode="decimal"
              className="h-10 rounded-lg border border-ink-300 bg-white px-3 text-sm text-ink-900 dark:border-ink-700 dark:bg-ink-950 dark:text-ink-50"
            />
          </View>

          <Text className="pb-2.5 text-ink-500 dark:text-ink-400">–</Text>

          <View className="flex-1">
            <Text className="mb-1.5 text-xs font-medium text-ink-600 dark:text-ink-300">
              At most
            </Text>
            <TextInput
              accessibilityLabel="At most"
              value={max}
              onChangeText={(nextMax) => onChange({ min, max: nextMax })}
              placeholder="Any"
              placeholderTextColor={colors.textMuted}
              keyboardType="decimal-pad"
              inputMode="decimal"
              className="h-10 rounded-lg border border-ink-300 bg-white px-3 text-sm text-ink-900 dark:border-ink-700 dark:bg-ink-950 dark:text-ink-50"
            />
          </View>
        </View>

        <Text className="mt-3 text-xs leading-4 text-ink-500 dark:text-ink-400">
          Uses the transaction size, regardless of whether money moved in or out.
        </Text>
      </View>
    </DropdownShell>
  );
}
