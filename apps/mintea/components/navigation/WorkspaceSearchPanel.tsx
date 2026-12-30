import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View, type ViewProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';

import { SceneModal } from '../SceneModal';
import { searchControlFocus } from '../../lib/searchFieldStyles';
import { useTheme } from '../../lib/theme';
import { useWebVisualViewport } from '../../lib/useWebVisualViewport';
import { findTransactionCommand, moveWorkspaceResult, searchWorkspaceCommands, submittedSearchResult, type WorkspaceCommand } from '../../lib/workspaceCommands';

// Keep the first matching destination first. A merchant can also be a task
// keyword (for example, “Target” matches goals), so retain a direct search.
const activityLookup: WorkspaceCommand = {
  ...findTransactionCommand, id: 'lookup-activity', label: 'Search transactions',
  detail: 'Look for a merchant, description or amount in Activity',
};

function searchOptions(text: string, native: boolean) {
  const commands = searchWorkspaceCommands(text, native);
  if (!text.trim()) return commands;
  return [...commands.slice(0, 1), activityLookup, ...commands.slice(1)];
}

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const iconButton = `h-[44px] w-[44px] android:min-h-[48px] android:min-w-[48px] shrink-0 items-center justify-center rounded-lg hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-700 web:motion-safe:transition-colors web:motion-safe:duration-100 ${searchControlFocus}`;

export function WorkspaceSearchPanel({ visible, close, dismissed, select }: {
  visible: boolean;
  close: () => void;
  dismissed: () => void;
  select: (command: WorkspaceCommand, activityQuery?: string) => void;
}) {
  const { colors } = useTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const isWeb = Platform.OS === 'web';
  const bounds = useWebVisualViewport(isWeb && visible);
  const desktop = isWeb && (bounds?.width ?? width) >= 640;
  const visibleHeight = bounds?.height ?? height;
  const field = useRef<TextInput>(null);
  const list = useRef<ScrollView>(null);
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [panelHeight, setPanelHeight] = useState(0);
  const scale = Math.max(1, fontScale);
  const shortWindow = visibleHeight / scale < 400;
  // Native landscape can lose more space when the keyboard opens. Measure
  // the panel so the input can keep focus while its header compacts.
  const compact = shortWindow || (panelHeight > 0 && panelHeight / scale < 320);
  const results = useMemo(() => searchOptions(query, !isWeb), [isWeb, query]);
  const current = results[active];

  function openResult(command: WorkspaceCommand, text: string) {
    if (command === activityLookup) select(findTransactionCommand, text.trim());
    else select(command);
  }

  useEffect(() => {
    if (!isWeb || !visible) return;
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isWeb, visible]);

  function updateQuery(value: string) {
    setQuery(value);
    setActive(0);
    // Start the new result set where Enter and the combobox selection start.
    list.current?.scrollTo({ y: 0, animated: false });
  }

  function revealResult(commandId: string) {
    const scroll = list.current;
    const viewport: HTMLElement | undefined = scroll?.getScrollableNode();
    const row = document.getElementById(`${id}-${commandId}`);
    if (!scroll || !viewport || !row || !viewport.contains(row)) return;
    const top = viewport.getBoundingClientRect().top;
    const { top: rowTop, bottom: rowBottom, height: rowHeight } = row.getBoundingClientRect();
    const offset = rowTop < top || rowHeight > viewport.clientHeight ? rowTop - top
      : Math.max(0, rowBottom - (top + viewport.clientHeight));
    if (offset !== 0) scroll.scrollTo({ y: Math.max(0, viewport.scrollTop + offset), animated: false });
  }

  const webInput = isWeb ? {
    role: 'combobox' as const,
    'aria-expanded': results.length > 0,
    'aria-autocomplete': 'list' as const,
    ...(results.length ? { 'aria-controls': `${id}-results` } : {}),
    ...(current ? { 'aria-activedescendant': `${id}-${current.id}` } : {}),
  } : {};
  // React Native Web forwards this DOM role, which the native types omit.
  const webList = isWeb ? { role: 'listbox' as unknown as ViewProps['role'], 'aria-label': 'Search results' } : {};
  // The workspace handles Escape on web because Modal handles it on keyup,
  // after a text composition may already have ended.
  const requestClose = isWeb ? undefined : close;

  return (
    <SceneModal transparent visible={visible} animationType="none" statusBarTranslucent navigationBarTranslucent
      onShow={() => {
        const input = field.current;
        if (isWeb || !input) return;
        // Leave room for Quick access on compact screens until the reader chooses to type.
        if (compact) AccessibilityInfo.sendAccessibilityEvent(input, 'focus');
        else input.focus();
      }} onRequestClose={requestClose} onDismiss={dismissed}
      {...(isWeb ? { 'aria-labelledby': `${id}-title` } : { accessibilityLabel: 'Search Mintea' })}>
      <SafeAreaView className="flex-1 bg-ink-950/50" style={bounds} edges={['top', 'bottom', 'left', 'right']}>
        {isWeb ? (
          <View className="absolute inset-0" aria-hidden {...{ onClick: close }} />
        ) : <Pressable className="absolute inset-0" accessible={false} importantForAccessibility="no" onPress={close} />}
        <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          className={`min-h-0 flex-1 px-3 ${desktop ? 'items-center' : 'justify-end py-2'}`}
          style={desktop ? { paddingTop: shortWindow ? 8 : Math.min(92, visibleHeight * 0.12), paddingBottom: shortWindow ? 8 : 16 } : undefined}>
          <View accessibilityViewIsModal onLayout={(event) => setPanelHeight(event.nativeEvent.layout.height)}
            className={`min-h-0 w-full max-w-[580px] flex-1 overflow-hidden rounded-[24px] border border-ink-200 bg-white shadow-xl dark:border-ink-700 dark:bg-ink-900 ${desktop ? 'max-h-[496px]' : 'self-center'}`}>
            <View className={`shrink-0 border-b border-ink-100 pt-2 dark:border-ink-800 ${compact ? 'pb-2 pl-2 pr-14 ios:pr-[52px] android:pr-[56px]' : 'gap-2 px-4 pb-3'}`}>
              <View className={compact ? 'absolute h-px w-px overflow-hidden opacity-0' : 'min-h-11 justify-center pr-12 ios:pr-[44px] android:pr-[48px]'}>
                <Text nativeID={`${id}-title`} accessibilityRole="header" aria-level={2}
                  className="min-w-0 text-lg font-semibold tracking-tight text-ink-950 dark:text-ink-50">Search Mintea</Text>
              </View>
              <View className="min-h-[48px] flex-row items-center gap-2 rounded-xl border border-field-outline bg-ink-50 px-2.5 dark:bg-ink-950">
                <Ionicons aria-hidden name="search-outline" size={19} color={colors.accent} accessible={false} />
                <TextInput ref={field} inputMode="search" accessibilityLabel="Find pages, tasks and transactions" placeholder={compact ? 'Search' : 'Pages, tasks or transactions'}
                  placeholderTextColor={colors.textMuted} value={query} onChangeText={updateQuery} maxLength={100}
                  autoComplete="off" autoCorrect={false} spellCheck={false} autoCapitalize="none"
                  submitBehavior="submit" blurOnSubmit={false} returnKeyType="search" onSubmitEditing={({ nativeEvent }) => {
                    const command = submittedSearchResult(nativeEvent.text, query, active, results, (text) => searchOptions(text, !isWeb));
                    if (command) openResult(command, nativeEvent.text);
                  }}
                  {...webInput}
                  onKeyPress={(event) => {
                    if (!isWeb) return;
                    const key = event.nativeEvent as unknown as KeyboardEvent;
                    if (key.defaultPrevented || key.isComposing || key.keyCode === 229 || key.shiftKey || key.altKey || key.ctrlKey || key.metaKey) return;
                    if (key.key !== 'ArrowDown' && key.key !== 'ArrowUp') return;
                    const next = moveWorkspaceResult(active, key.key === 'ArrowDown' ? 1 : -1, results.length);
                    const command = results[next];
                    if (!command) return;
                    event.preventDefault();
                    setActive(next);
                    revealResult(command.id);
                  }}
                  className={`min-h-12 ios:min-h-[44px] android:min-h-[48px] min-w-0 flex-1 rounded-lg px-1 py-2 text-base text-ink-950 dark:text-ink-50 ${searchControlFocus}`}
                />
                {query.length > 0 ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search"
                  onPress={() => { updateQuery(''); field.current?.focus(); }} className={iconButton}>
                  <Ionicons aria-hidden name="close-circle-outline" size={19} color={colors.textMuted} accessible={false} />
                </Pressable> : null}
              </View>
              <View pointerEvents="box-none" className={`absolute top-2 ${compact ? 'right-2' : 'right-4'}`}>
                <Pressable accessibilityRole="button" accessibilityLabel="Close search" onPress={close} className={iconButton}>
                  <Ionicons aria-hidden name="close" color={colors.textMuted} size={22} accessible={false} />
                </Pressable>
              </View>
            </View>
            {/* Web's on-drag mode would also blur the input on scrollTo. */}
            <ScrollView ref={list} className="min-h-0 flex-1" contentContainerClassName={`gap-1 px-2 sm:px-3 ${compact ? 'py-1' : 'py-3'}`}
              keyboardShouldPersistTaps="always" keyboardDismissMode={isWeb ? 'none' : 'on-drag'}>
              <Text accessibilityLiveRegion="polite" aria-live="polite"
                className="px-3 pb-1 text-xs font-semibold text-ink-600 dark:text-ink-300">
                {query.trim() ? results.length === 1 ? 'Search in Activity' : `${results.length} options` : 'Quick access'}
              </Text>
              <View nativeID={`${id}-results`} {...webList}>
                {results.map(({ id: commandId, label, detail, icon }, index) => (
                  <Pressable key={commandId} nativeID={`${id}-${commandId}`}
                    {...(isWeb ? { role: 'option', 'aria-selected': active === index, tabIndex: -1 } as const : { accessibilityRole: 'button' } as const)}
                    accessibilityLabel={label} accessibilityHint={detail}
                    onPress={() => openResult(results[index]!, query)} className={`min-h-14 flex-row items-center gap-3 rounded-xl px-3 py-2 ${focus} ${
                      isWeb && active === index ? 'bg-mint-50 active:bg-mint-100 dark:bg-mint-950 dark:active:bg-mint-900'
                        : 'hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 dark:active:bg-ink-700'
                    }`}>
                    <View className="h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-100 dark:bg-ink-800">
                      <Ionicons name={icon} size={18} color={colors.accent} accessible={false} aria-hidden />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 sm:text-base">{label}</Text>
                      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{detail}</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={colors.textMuted} accessible={false} aria-hidden />
                  </Pressable>
                ))}
              </View>
            </ScrollView>
            {desktop && !compact && results.length > 0 ? <Text className="shrink-0 border-t border-ink-100 px-4 py-2 text-xs leading-5 text-ink-600 dark:border-ink-800 dark:text-ink-300">
              ↑ ↓ Move   Enter Open   Esc Close
            </Text> : null}
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SceneModal>
  );
}
