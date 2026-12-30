import { useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import {
  AccessibilityInfo, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View,
  type TextInput, type View as NativeView,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  formatFullDate,
  formatShortDate,
  isValidIsoDate,
  validateReportDateSelection,
  type ReportDateSelection,
  type ReportFilters,
} from '@mintea/core';

import Ionicons from '@expo/vector-icons/Ionicons';

import { SceneModal } from '../SceneModal';
import { useIosDismissalRecovery } from '../../lib/useIosDismissalRecovery';
import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { useTheme } from '../../lib/theme';
import { useBreakpoint } from '../../lib/breakpoints';
import { DateInput } from '../DateInput';
import { DesktopChoiceDropdown, DesktopMultiSelectDropdown, type FilterAnchor } from '../DesktopFilterDropdown';
import { FilterChip, MultiSelectSheet, ChoiceSheet, type SelectOption } from '../FilterSheet';
import { Button, IconButton } from '../ui';

export const REPORT_PERIODS: { value: Exclude<ReportDateSelection['preset'], 'custom'>; label: string }[] = [
  { value: 'thisMonth', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'last3', label: 'Last 3 months' },
  { value: 'last12', label: 'Last 12 months' },
  { value: 'ytd', label: 'This year' },
];

export const REPORT_FACETS = [
  { key: 'accountIds', title: 'Accounts', unavailable: 'Unavailable account' },
  { key: 'categoryIds', title: 'Categories', unavailable: 'Unavailable category' },
  { key: 'merchantIds', title: 'Merchants', unavailable: 'Merchant outside loaded activity' },
  { key: 'tagIds', title: 'Tags', unavailable: 'Tag outside loaded activity' },
] as const;

type Facet = typeof REPORT_FACETS[number]['key'];
export type ReportOptions = Record<Facet, SelectOption[]>;

export function reportRangeLabel({ start, end }: { start: string; end: string }) {
  if (start === end) return formatFullDate(end);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  if (sameMonth) return `${formatShortDate(start)}–${Number(end.slice(-2))}, ${end.slice(0, 4)}`;
  const first = sameYear ? formatShortDate(start) : `${formatShortDate(start)}, ${start.slice(0, 4)}`;
  return `${first} – ${formatShortDate(end)}, ${end.slice(0, 4)}`;
}

export function reportPeriodLabel(period: ReportDateSelection): string {
  return period.preset === 'custom'
    ? reportRangeLabel(period)
    : REPORT_PERIODS.find((entry) => entry.value === period.preset)?.label ?? 'This month';
}

type ChoicePresentation<T> = { attempt: number; closing?: { choice: T | null } };

export function ReportChoice<T extends string>({ title, options, value, onChange, icon, triggerRef, wrapLabel = false }: {
  title: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  icon: 'calendar-outline' | 'layers-outline' | 'wallet-outline';
  triggerRef?: RefObject<NativeView | null>;
  wrapLabel?: boolean;
}) {
  const { isWide, width } = useBreakpoint();
  const compact = width < 460;
  const { colors } = useTheme();
  const localRef = useRef<NativeView | null>(null);
  const ref = triggerRef ?? localRef;
  const pendingChoice = useRef<T | null>(null);
  const [anchor, setAnchor] = useState<FilterAnchor | null>(null);
  const [sheet, setSheet] = useState<ChoicePresentation<T> | null>(null);
  const presented = useRef<ChoicePresentation<T> | null>(null);
  const visible = sheet !== null && !sheet.closing;
  const label = options.find((choice) => choice.value === value)?.label;

  function cancelChoice(current: ChoicePresentation<T> | null) {
    if (!current?.closing || presented.current !== current) return;
    // A detached iOS sheet cannot finish a choice or open the dates dialog.
    present(current.closing.choice === null ? null : { attempt: current.attempt + 1 });
  }
  useLayoutEffect(() => () => cancelChoice(presented.current), []);
  useIosDismissalRecovery(sheet?.closing ? sheet : null, cancelChoice);

  function present(next: ChoicePresentation<T> | null) {
    presented.current = next;
    setSheet(next);
  }

  function select(next: T) {
    if (!presented.current || presented.current.closing) return;
    // A period choice can open Custom Dates. Wait for the iOS picker to finish closing.
    if (Platform.OS === 'ios') pendingChoice.current ??= next;
    else onChange(next);
  }

  function close() {
    const current = presented.current;
    if (!current || current.closing) return;
    present(Platform.OS === 'ios' ? { ...current, closing: { choice: pendingChoice.current } } : null);
    pendingChoice.current = null;
  }

  const props = { title, options, value, visible, onClose: close, onChange: select };

  return (
    <View className="min-w-0 shrink">
      <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${label}`} aria-expanded={visible}
        accessibilityState={{ expanded: visible }} ref={ref} onPress={() => {
          if (presented.current) return;
          if (Platform.OS === 'web' && isWide && ref.current) {
            ref.current.measureInWindow((x, y, width, height) => {
              setAnchor(width > 0 ? { x, y, width, height } : null);
              present({ attempt: 0 });
            });
          } else {
            setAnchor(null);
            present({ attempt: 0 });
          }
        }}
        className={`${Platform.OS === 'web' ? 'min-h-11' : 'ios:min-h-[44px] android:min-h-[48px] active:bg-ink-100 dark:active:bg-ink-800'} flex-row items-center justify-center rounded-full border border-ink-200 bg-white ${compact ? 'gap-1 px-2.5' : 'gap-2 px-3.5'} hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800`}>
        {isWide || (!compact && icon === 'calendar-outline') ? <Ionicons accessible={false} aria-hidden name={icon} size={16} color={colors.textMuted} /> : null}
        <Text numberOfLines={wrapLabel ? undefined : 1}
          className="min-w-0 shrink text-center text-sm font-medium text-ink-900 dark:text-ink-100">{label}</Text>
        <Ionicons accessible={false} aria-hidden name="chevron-down" size={13} color={colors.textMuted} />
      </Pressable>
      {sheet ? anchor ? <DesktopChoiceDropdown {...props} anchor={anchor} /> : (
        <ChoiceSheet key={sheet.attempt} {...props} {...(Platform.OS === 'ios' ? { onDismiss: () => {
          if (!sheet.closing || presented.current !== sheet) return;
          present(null);
          if (sheet.closing.choice !== null) onChange(sheet.closing.choice);
        } } : {})} />
      ) : null}
    </View>
  );
}

export function ReportDialog({
  title, children, close, back = close, busy = false, scrollRef, visible = true, onDismiss,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  busy?: boolean;
  back?: () => void;
  scrollRef?: Ref<ScrollView>;
  visible?: boolean;
  onDismiss?: () => void;
}) {
  const titleRef = useRef<Text>(null);
  // Native back and the web Modal's active-only Escape handler must step back
  // once. A second global key listener would also close the outer dialog.
  const requestBack = () => { if (!busy) back(); };
  const closeLabel = `Close ${title === 'Ask Mintea' ? title : title.toLowerCase()}`;

  const heading = <Text ref={titleRef} accessibilityRole="header" aria-level={2} className="min-w-0 flex-1 text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">{title}</Text>;

  if (Platform.OS !== 'web') {
    const dismiss = () => {
      if (busy) return;
      Keyboard.dismiss();
      close();
    };
    return (
      <SceneModal visible={visible} transparent animationType="none" onRequestClose={requestBack} onDismiss={onDismiss} onShow={() => {
        if (titleRef.current) AccessibilityInfo.sendAccessibilityEvent(titleRef.current, 'focus');
      }}>
        <SafeAreaProvider>
          <SafeAreaView className="flex-1 bg-black/40">
            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
              className="min-h-0 flex-1 items-center justify-end p-2 sm:justify-center sm:p-4">
              <View accessibilityViewIsModal className="max-h-full w-full max-w-lg overflow-hidden rounded-[22px] bg-white dark:bg-ink-900">
                <View className="flex-row items-center justify-between gap-3 border-b border-ink-100 px-4 py-2 dark:border-ink-800 sm:px-6">
                  {heading}
                  <IconButton name="close" label={closeLabel} onPress={dismiss} disabled={busy} className="min-h-12 min-w-12" />
                </View>
                <ScrollView ref={scrollRef} style={{ flexGrow: 0, flexShrink: 1 }}
                  keyboardShouldPersistTaps="handled" keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}
                  contentContainerClassName="gap-4 p-4 sm:p-6">
                  {children}
                </ScrollView>
              </View>
            </KeyboardAvoidingView>
          </SafeAreaView>
        </SafeAreaProvider>
      </SceneModal>
    );
  }

  return (
    <SceneModal visible={visible} aria-label={title} transparent animationType="none" onRequestClose={requestBack}>
      <View className="flex-1 justify-end bg-black/40 p-2 sm:justify-center sm:p-4">
        <View accessibilityViewIsModal
          className="max-h-[90%] w-full max-w-lg self-center overflow-hidden rounded-[22px] bg-white shadow-xl dark:bg-ink-900">
          <View className="flex-row items-center justify-between gap-3 border-b border-ink-100 px-4 py-2 dark:border-ink-800 sm:px-6 sm:py-3">
            {heading}
            <IconButton name="close" label={closeLabel} onPress={close} disabled={busy} />
          </View>
          <ScrollView ref={scrollRef} style={{ flexGrow: 0, flexShrink: 1 }}
            keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4 sm:p-6">
            {children}
          </ScrollView>
        </View>
      </View>
    </SceneModal>
  );
}

export function CustomReportDates({
  range, today, close, apply, compare = true,
}: {
  range: { start: string; end: string };
  today: string;
  close: () => void;
  apply: (period: ReportDateSelection) => void;
  compare?: boolean;
}) {
  const [start, setStart] = useState(range.start);
  const [end, setEnd] = useState(range.end);
  const [error, setError] = useState<string | null>(null);
  const endInput = useRef<TextInput>(null);
  const native = Platform.OS !== 'web';

  function submit() {
    const selection = { preset: 'custom' as const, start: start.trim(), end: end.trim() };
    const problem = validateReportDateSelection(selection, today);
    if (problem) { setError(problem); return; }
    apply(selection);
    close();
  }

  return (
    <ReportDialog title="Custom dates" close={close}>
      <View className="gap-3">
        <DateInput label="Start date" accessibilityLabel="Report start date" value={start} today={today}
          max={isValidIsoDate(end) && end <= today ? end : today} onChange={(value) => { setError(null); setStart(value); }}
          {...(native ? { returnKeyType: 'next', submitBehavior: 'submit', onSubmitEditing: () => endInput.current?.focus() } : {})} />
        <DateInput ref={endInput} label="End date" accessibilityLabel="Report end date" value={end} today={today} max={today}
          min={isValidIsoDate(start) && start <= today ? start : undefined} onChange={(value) => { setError(null); setEnd(value); }} submitBehavior="submit" onSubmitEditing={submit}
          {...(native ? { returnKeyType: 'done', submitBehavior: 'submit' } : {})} />
      </View>
      <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
        Dates include both days.{compare ? ' Comparison uses the immediately preceding period of the same length.' : ''}
      </Text>
      {error ? <Text accessibilityLiveRegion="polite" className="text-sm text-negative dark:text-red-400">{error}</Text> : null}
      <Button label="Apply dates" onPress={submit} className="self-start" />
    </ReportDialog>
  );
}

export function ReportFilterBar({
  filters, options, changeFilters, tagsFirst = false,
}: {
  filters: ReportFilters;
  options: ReportOptions;
  changeFilters: (filters: ReportFilters) => void;
  tagsFirst?: boolean;
}) {
  const { isWide } = useBreakpoint();
  const desktop = Platform.OS === 'web' && isWide;
  const anchors = useRef<Partial<Record<Facet, NativeView>>>({});
  const [open, setOpen] = useState<Facet | null>(null);
  const [anchor, setAnchor] = useState<FilterAnchor | null>(null);
  const selectedFacet = REPORT_FACETS.find((facet) => facet.key === open);
  const facets = tagsFirst ? [REPORT_FACETS[3], ...REPORT_FACETS.slice(0, 3)] : REPORT_FACETS;
  const count = REPORT_FACETS.reduce((total, { key }) => total + filters[key].length, 0);

  function show(key: Facet) {
    setAnchor(null);
    const ref = anchors.current[key];
    if (desktop && ref) {
      ref.measureInWindow((x, y, width, height) => {
        setAnchor(width > 0 ? { x, y, width, height } : null);
        setOpen(key);
      });
    } else setOpen(key);
  }

  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap items-center gap-2">
        {facets.map(({ key, title }) => (
          <FilterChip
            key={key}
            ref={(node) => { if (node) anchors.current[key] = node; }}
            label={filters[key].length ? `${title} · ${filters[key].length}` : tagsFirst && key === 'tagIds' ? 'Choose tags' : title}
            active={filters[key].length > 0}
            onPress={() => show(key)}
          />
        ))}
        {count ? (
          <Button label="Clear filters" variant="ghost" onPress={() => changeFilters({ accountIds: [], categoryIds: [], merchantIds: [], tagIds: [] })} />
        ) : null}
      </View>

      {selectedFacet ? (() => {
        const { key, title, unavailable } = selectedFacet;
        const known = new Set(options[key].map((option) => option.id));
        const choices = [
          ...options[key],
          ...filters[key].filter((id) => !known.has(id)).map((id, index) => ({
            id,
            label: `${unavailable} ${index + 1}`,
            sublabel: 'Previously selected',
          })),
        ];
        const props = {
          visible: true,
          title,
          options: choices,
          selected: filters[key],
          onChange: (ids: string[]) => changeFilters({ ...filters, [key]: ids }),
          onClose: () => setOpen(null),
          searchPlaceholder: `Search ${title.toLowerCase()}`,
        };
        return desktop && anchor
          ? <DesktopMultiSelectDropdown key={key} {...props} anchor={anchor} />
          : <MultiSelectSheet key={key} {...props} />;
      })() : null}
    </View>
  );
}
