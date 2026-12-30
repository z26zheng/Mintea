import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View, type ViewProps } from 'react-native';
import { useIsFocused, useLocalSearchParams, useNavigation, useRouter, type TabNavigationState } from 'expo-router';
import { CommonActions, useNavigationState, type NavigationState, type ParamListBase } from 'expo-router/react-navigation';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsMutating } from '@tanstack/react-query';

import { moveWorkspaceResult, submittedSearchResult } from '../../lib/workspaceCommands';
import { destinations } from '../../lib/appDestinations';
import { BREAKPOINTS } from '../../lib/breakpoints';
import { useRememberRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';
import { useUnobscuredWindowHeight } from '../../lib/useUnobscuredWindowHeight';
import { searchControlFocus } from '../../lib/searchFieldStyles';
import { useAuth } from '../../lib/auth';
import { guardWebBeforeUnload } from '../../lib/webSignInRecovery';
import { Card, DecorativeIcon, Divider, Screen, Title } from '../../components/ui';
import { ProfileSettings } from '../../components/settings/ProfileSettings';
import { BankSettings } from '../../components/settings/BankSettings';
import { OrganizeSettings, SettingsRow } from '../../components/settings/SettingsLinks';
import { AccessSettings } from '../../components/settings/AccessSettings';
import { settingsDraftCount, updateBankPhoneDraft, type SettingsDrafts } from '../../components/settings/settingsDrafts';
import { settingsNavigationBlockingMutations } from '../../components/settings/settingsMutations';
import { revealProfileIdentity } from '../../components/settings/webSettingsFocus';
import { focusNativeSetting } from '../../components/settings/nativeSettingsFocus';
import {
  draftDestinations, resolveSettingsSection, resolveSettingsTask, searchSettings, settingsSections, settingsTopics,
  type SettingsResult, type SettingsSection, type SettingsTopic,
} from '../../components/settings/settingsCatalog';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const colorMotion = 'web:motion-safe:transition-colors web:motion-safe:duration-150';

function previousSettingsTab(state: NavigationState) {
  if (state.type !== 'tab' || state.routes[state.index]?.name !== 'settings') return;
  const { history } = state as TabNavigationState<ParamListBase>;
  const previousKey = history.at(-2)?.key;
  const previous = state.routes.find((route) => route.key === previousKey);
  if (previous?.name === 'settings') return;
  return destinations.find((destination) => destination.route === previous?.name);
}

export default function Settings() {
  // Keep edits through a verified viewer's session refresh, but drop the
  // entire workspace (including hidden panels and search) when they leave.
  const { queryViewer } = useAuth();
  return queryViewer ? <SettingsWorkspace key={queryViewer} /> : null;
}

function SettingsWorkspace() {
  const params = useLocalSearchParams<{ section?: string; task?: string }>();
  const { section, task } = params;
  // Expo keeps cleared keys with undefined values. The iOS return button
  // also needs its marker after this screen consumes the one-time task.
  const unrelatedConnectionParams = task === 'connections' && Object.entries(params).some(([name, value]) =>
    value !== undefined && name !== 'section' && name !== 'task' &&
    !(Platform.OS === 'ios' && name === 'fromDeletionReview' && value === '1'));
  const focused = useIsFocused();
  const isWeb = Platform.OS === 'web';
  const resultsId = useId();
  const router = useRouter();
  const tabNavigation = useNavigation();
  const previousTab = useNavigationState(previousSettingsTab);
  const remember = useRememberRouteModal();
  const { colors } = useTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const layoutHeight = useUnobscuredWindowHeight(width, height) / fontScale;
  const wide = width / fontScale >= 1060 && layoutHeight >= 510;
  const compact = !wide && layoutHeight < 510 && width / fontScale >= 520;
  const wrapSections = !wide && width / fontScale < 360;
  const bottomTabs = width < BREAKPOINTS.md;
  const backLabel = focused && bottomTabs && previousTab
    ? `Back to ${previousTab.short ?? previousTab.label}` : null;
  // Reserve space for a multi-line confirmation and both actions above
  // the phone tabs, including when the return action is visible.
  const headerThreshold = wide ? 510 : compact ? 400 : wrapSections ? 620 : 560;
  const scrollHeader = layoutHeight < headerThreshold + (bottomTabs ? 48 / fontScale : 0);
  const current = resolveSettingsSection(section);
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const exitBusy = useIsMutating(settingsNavigationBlockingMutations) > 0;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const { sessionScope, canChangeSignInEmail, retainingSession } = useAuth();
  const [drafts, setDrafts] = useState<SettingsDrafts>({ bankPhones: {} });
  // A replacement credential for the same user must also drop the proposed address.
  if (drafts.email && (drafts.email.sessionScope !== sessionScope || (!canChangeSignInEmail && !retainingSession))) {
    setDrafts({ ...drafts, email: undefined });
  }
  const count = settingsDraftCount(drafts);
  const draftLinks = draftDestinations(drafts);
  const dirty = count > 0;
  const draftLabel = count === 1 ? '1 draft' : `${count} drafts`;
  const target = useRef<View>(null);
  const [mountedTarget, setMountedTarget] = useState<View | null>(null);
  const captureTarget = useCallback((node: View | null) => {
    target.current = node;
    setMountedTarget(node);
  }, []);
  const [topic, setTopic] = useState<SettingsTopic | null>(null);
  const input = useRef<TextInput>(null);
  const heading = useRef<Text>(null);
  const panel = useRef<ScrollView>(null);
  const panelContent = useRef<View>(null);
  const identityCard = useRef<View>(null);
  const [requestedFocus, setRequestedFocus] = useState<SettingsSection | null>(null);
  const searching = query.trim().length > 0;
  const findSettings = (value: string) => searchSettings(value, !isWeb, drafts);
  const results = searching ? findSettings(query) : [];
  const selection = results[active];
  const currentTopic = topic && settingsTopics[topic].section === current.key ? topic : null;

  function updateQuery(value: string) {
    setQuery(value);
    setActive(0);
    if (value) setRequestedFocus(null);
  }

  const canNavigate = useCallback((key: SettingsSection, next: SettingsTopic | null = null) =>
    !exitBusy && (!busy || next === 'session' || next === 'identity' || (next === null && (key === 'profile' || key === 'access'))),
  [busy, exitBusy]);

  const canChoose = (result: SettingsResult) =>
    'topic' in result ? canNavigate(result.section, result.topic) : !busy;

  useEffect(() => {
    if (!isWeb || !dirty) return;
    return guardWebBeforeUnload(window);
  }, [dirty, isWeb]);

  // A command can arrive while the same tab already has an unrelated search.
  // Consume the one-time task so it can be chosen again after closing the row.
  useEffect(() => {
    if (!focused || !task) return;
    const next = unrelatedConnectionParams ? null : resolveSettingsTask(current.key, task, !isWeb);
    if (!canNavigate(current.key, next)) return;
    updateQuery('');
    setTopic(next);
    setRequestedFocus(current.key);
    router.setParams({ task: undefined });
  }, [canNavigate, current.key, focused, isWeb, router, task, unrelatedConnectionParams]);

  useEffect(() => {
    if (!focused || requestedFocus !== current.key || searching) return;
    const exactTarget = currentTopic ? target.current : null;
    if (exactTarget || !currentTopic) setRequestedFocus(null);
    const destination = exactTarget ?? heading.current;
    if (!destination) return;
    if (!isWeb) {
      const announceFocus = () => AccessibilityInfo.sendAccessibilityEvent(destination, 'focus');
      const viewport = panel.current;
      const content = panelContent.current;
      if (!viewport || !content) return announceFocus();
      focusNativeSetting(destination, viewport, content, currentTopic === 'identity' ? identityCard.current : null,
        () => viewport === panel.current && content === panelContent.current
          && destination === (exactTarget ? target.current : heading.current),
        announceFocus);
      return;
    }
    const node = destination as unknown as HTMLElement;
    const disclosure = () => node.querySelector<HTMLElement>('[aria-expanded="true"]');
    const control = currentTopic === 'household-plan' ? disclosure()
      : node.querySelector<HTMLElement>('input, [aria-pressed="true"]') ?? disclosure();
    const visibleControl = control ?? node;
    visibleControl.focus({ preventScroll: true });
    if (currentTopic === 'identity') {
      revealProfileIdentity(visibleControl, identityCard.current as unknown as HTMLElement | null,
        panel.current?.getScrollableNode());
      return;
    }
    const reveal = currentTopic === 'session' || currentTopic === 'other-sessions' ? node : visibleControl;
    reveal.scrollIntoView({ block: currentTopic === 'household-plan' ? 'start' : 'nearest', inline: 'nearest' });
  }, [current.key, currentTopic, focused, isWeb, mountedTarget, requestedFocus, searching]);

  function navigate(key: SettingsSection, next: SettingsTopic | null = null) {
    if (!canNavigate(key, next)) return;
    if (key !== section) router.setParams({ section: key });
    if ((key === current.key || scrollHeader) && !searching) panel.current?.scrollTo({ y: 0, animated: false });
    setRequestedFocus(null);
    setTopic(next);
    updateQuery('');
    if (searching && !isWeb) Keyboard.dismiss();
  }

  function choose(result: SettingsResult) {
    if (!canChoose(result)) return;
    if ('path' in result) {
      if (!isWeb) Keyboard.dismiss();
      const path = typeof result.path === 'string' ? result.path : result.path.pathname;
      if (path.startsWith('/(tabs)/')) router.navigate(result.path);
      else {
        remember(result.path, input.current, () => input.current);
        router.push(result.path);
      }
    } else {
      navigate(result.section, result.topic);
      setRequestedFocus(result.section);
    }
  }

  function resumeDraft() {
    if (busy || !draftLinks.length) return;
    if (draftLinks.length === 1) {
      if (!isWeb) Keyboard.dismiss();
      choose(draftLinks[0]!);
      return;
    }
    updateQuery('drafts');
    if (isWeb) input.current?.focus();
    else Keyboard.dismiss();
  }

  const revealSession = useCallback((node: View) => {
    // Keep the whole decision above the bottom navigation when possible,
    // including any error above the actions.
    if (isWeb) {
      (node as unknown as HTMLElement).scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    const viewport = panel.current;
    const content = panelContent.current;
    if (!viewport || !content) return;
    viewport.getNativeScrollRef()?.measureInWindow((_x, top, _width, height) => {
      node.measureInWindow((_left, y, _w, blockHeight) => {
        if (height <= 0 || blockHeight <= 0 || (y >= top && y + blockHeight <= top + height)) return;
        node.measureLayout(content, (_x, offset) => {
          if (viewport !== panel.current || content !== panelContent.current) return;
          const inset = Math.max(8, height - blockHeight - 8);
          viewport.scrollTo({ y: Math.max(0, offset - (y < top ? 8 : inset)), animated: false });
        });
      });
    });
  }, [isWeb]);

  const panelProps = {
    targetRef: captureTarget,
    revealSession,
    topic: currentTopic,
    onTopic: (next: SettingsTopic | null) => {
      // The other-device result disappears when opening this sign-in's controls.
      // Follow it to the new disclosure, including on short access panels.
      setRequestedFocus(currentTopic === 'other-sessions' && next === 'session' ? current.key : null);
      setTopic(next);
    },
  };
  const searchProps = isWeb ? {
    role: 'combobox' as const,
    'aria-expanded': searching,
    'aria-autocomplete': 'list' as const,
    ...(searching ? { 'aria-controls': resultsId } : {}),
    ...(selection ? { 'aria-activedescendant': `${resultsId}-${selection.id}` } : {}),
  } : {};
  const listProps = isWeb ? { role: 'listbox' as unknown as ViewProps['role'], 'aria-label': 'Matching settings' } : {};
  const search = (
    <View testID="settings-search-field" className="min-h-11 flex-row items-center gap-2 rounded-2xl border border-field-outline bg-white pl-3 dark:bg-ink-900">
      <Ionicons aria-hidden name="search-outline" size={17} color={colors.textMuted} accessible={false} />
      <TextInput ref={input} nativeID="settings-search-input" inputMode="search" accessibilityLabel="Search settings" placeholder="Search settings"
        placeholderTextColor={colors.textMuted} value={query} onChangeText={updateQuery} editable={!exitBusy}
        autoCorrect={false} autoComplete="off" autoCapitalize="none" returnKeyType="search" maxLength={100}
        submitBehavior="submit" blurOnSubmit={false} onSubmitEditing={({ nativeEvent }) => {
          const result = submittedSearchResult(nativeEvent.text, query, active, results, findSettings);
          if (result) choose(result);
        }} {...searchProps}
        onKeyPress={(event) => {
          if (!isWeb) return;
          const key = event.nativeEvent as unknown as KeyboardEvent;
          if (key.isComposing || key.keyCode === 229) return;
          if (key.key === 'Escape') {
            event.preventDefault();
            updateQuery('');
            return;
          }
          if (key.key !== 'ArrowDown' && key.key !== 'ArrowUp') return;
          const next = moveWorkspaceResult(active, key.key === 'ArrowDown' ? 1 : -1, results.length);
          if (next < 0) return;
          event.preventDefault();
          setActive(next);
          document.getElementById(`${resultsId}-${results[next]!.id}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }}
        className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] min-w-0 flex-1 rounded-lg px-1 text-base text-ink-900 dark:text-ink-50 ${searchControlFocus}`} />
      {query.length ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear settings search" disabled={exitBusy}
          onPress={() => { updateQuery(''); input.current?.focus(); }}
          className={`h-11 w-11 ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] items-center justify-center rounded-xl hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 dark:active:bg-ink-700 ${searchControlFocus} ${colorMotion}`}>
          <Ionicons name="close" size={18} color={colors.textMuted} accessible={false} aria-hidden />
        </Pressable>
      ) : null}
    </View>
  );

  const navigation = (
    <View className={`gap-1 rounded-2xl border border-ink-200/80 bg-white p-1.5 dark:border-ink-800 dark:bg-ink-900 ${wide ? '' : 'flex-row flex-wrap'}`}
      role="group" accessibilityLabel="Settings sections">
      {settingsSections.map(({ key, title, description, icon }) => {
        const selected = !searching && key === current.key;
        const disabled = !canNavigate(key);
        return (
          <Pressable key={key} accessibilityRole="button" accessibilityLabel={title} accessibilityHint={description}
            accessibilityState={{ selected, disabled }} aria-pressed={selected} disabled={disabled}
            testID={`settings-section-${key}`} onPress={() => navigate(key)}
            className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] items-center rounded-xl ${focus} ${colorMotion} ${wide
              ? 'flex-row gap-2.5 px-2 py-2.5'
              : `min-w-0 justify-center px-1 py-2 ${wrapSections ? 'grow basis-[46%]' : 'flex-1'}`} ${selected
              ? 'bg-mint-50 active:bg-mint-100 dark:bg-mint-950 dark:active:bg-mint-900'
              : 'hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 dark:active:bg-ink-700'}`}>
            {wide ? (
              <View className={`h-9 w-9 shrink-0 items-center justify-center rounded-xl ${selected
                ? 'bg-mint-100 dark:bg-mint-900' : 'bg-ink-100 dark:bg-ink-800'}`}>
                <Ionicons name={icon} color={selected ? colors.accent : colors.textMuted} size={18} accessible={false} aria-hidden />
              </View>
            ) : null}
            <View className={wide ? 'min-w-0 flex-1 gap-0.5' : ''}>
              <Text className={`font-semibold ${wide ? 'text-base' : 'text-center text-sm'} ${selected
                ? 'text-mint-800 dark:text-mint-300' : 'text-ink-700 dark:text-ink-200'}`}>{title}</Text>
              {wide ? <Text className="text-xs leading-4 text-ink-600 dark:text-ink-300">{description}</Text> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );

  const title = (
    <View className={`min-h-11 flex-row flex-wrap items-center justify-between gap-2 ${compact ? '' : 'pb-3 pt-4 sm:pb-6 sm:pt-9'}`}>
      <Title>Settings</Title>
      {dirty ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Review ${draftLabel}`}
          accessibilityHint={draftLinks.length === 1 ? draftLinks[0]!.detail : 'Choose an unsaved setting to review.'}
          disabled={busy} onPress={resumeDraft}
          className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] flex-row items-center gap-1.5 rounded-xl px-2 hover:bg-mint-50 active:bg-mint-100 dark:hover:bg-mint-950 dark:active:bg-mint-900 ${focus} ${colorMotion}`}>
          <Ionicons name="create-outline" color={colors.accent} size={17} accessible={false} aria-hidden />
          <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">{draftLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );

  // Short Settings panels scroll the title out of view when revealing Profile.
  // Keep the return action above that panel so it remains available there too.
  const back = backLabel ? (
    <View className="shrink-0 px-4 sm:px-7">
      <Pressable accessibilityRole="button" accessibilityLabel={backLabel} disabled={exitBusy} accessibilityState={{ disabled: exitBusy }}
        onPress={() => {
          const state = tabNavigation.getState();
          if (exitBusy || !state || !tabNavigation.isFocused() || previousSettingsTab(state) !== previousTab) return;
          if (!isWeb) Keyboard.dismiss();
          tabNavigation.dispatch({ ...CommonActions.goBack(), target: state.key });
        }}
        className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] max-w-full self-start flex-row items-center gap-2 rounded-xl px-2 hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-700 ${focus} ${colorMotion} ${exitBusy ? 'opacity-50' : ''}`}>
        <DecorativeIcon name="arrow-back" size={18} color={colors.accent} />
        <Text className="min-w-0 shrink py-1 text-sm font-semibold text-mint-800 dark:text-mint-300">
          {backLabel}
        </Text>
      </Pressable>
    </View>
  ) : null;

  const header = (
    <View className={wide ? 'w-60 shrink-0 gap-3' : compact ? 'gap-1.5' : 'gap-2'}>
      <View className={compact ? 'flex-row items-center gap-4' : ''}>
        {wide ? null : title}
        <View className={compact ? 'min-w-0 flex-1' : ''}>{search}</View>
      </View>
      {wide || !searching ? navigation : null}
    </View>
  );

  const matches = searching ? (
    <View className="gap-2">
      <Text accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite"
        className="text-sm font-medium text-ink-600 dark:text-ink-300">
        {results.length ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : 'No settings found'}
      </Text>
      <View nativeID={resultsId} {...listProps}>
        {results.length ? (
          <Card className="overflow-hidden">
            {results.map((result, index) => (
              <Fragment key={result.id}>
                {index ? <Divider /> : null}
                <SettingsRow label={result.label} icon={result.icon} disabled={!canChoose(result)}
                  nativeID={`${resultsId}-${result.id}`} highlighted={isWeb ? active === index : undefined}
                  detail={`${settingsSections.find(({ key }) => key === result.section)!.title} · ${result.detail}`}
                  onPress={() => choose(result)} />
              </Fragment>
            ))}
          </Card>
        ) : null}
      </View>
      {!results.length ? (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
          Try a setting such as “time zone”, “bank” or “export”.
        </Text>
      ) : wide && isWeb ? (
        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">↑ ↓ Move   Enter Open   Esc Clear</Text>
      ) : null}
    </View>
  ) : null;

  const details = (
    <View key={current.key} className={searching ? 'hidden' : 'gap-3'}>
      <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={2}
        className={wide ? 'text-2xl font-semibold tracking-tight text-ink-900 dark:text-ink-50'
          : isWeb ? 'sr-only' : 'text-sm font-semibold text-ink-700 dark:text-ink-300'}>{current.title}</Text>
      {current.key === 'profile' ? <ProfileSettings {...panelProps} identityCardRef={identityCard}
        hasDrafts={dirty} nameDraft={drafts.name} timeZoneDraft={drafts.timezone}
        onNameDraft={(name, expected) => setDrafts((previous) => expected && previous.name !== expected
          ? previous : { ...previous, name })}
        onTimeZoneDraft={(timezone, expected) => setDrafts((previous) => expected && previous.timezone !== expected
          ? previous : { ...previous, timezone })} />
        : current.key === 'banks' ? <BankSettings {...panelProps} phoneDrafts={drafts.bankPhones}
          onPhoneDraft={(id, draft, expected) => setDrafts((previous) => expected && previous.bankPhones[id] !== expected
            ? previous : updateBankPhoneDraft(previous, id, draft))} />
        : current.key === 'tools' ? <OrganizeSettings /> : <AccessSettings {...panelProps} hasDrafts={dirty} emailDraft={drafts.email}
          onEmailDraft={(email, expected) => setDrafts((previous) => expected && previous.email !== expected
            ? previous : { ...previous, email })} />}
    </View>
  );
  const keyboard = { keyboardShouldPersistTaps: 'handled' as const, automaticallyAdjustKeyboardInsets: Platform.OS === 'ios' };

  // At short heights (including larger text) a fixed header can consume
  // nearly the entire viewport. Keep one scroll owner for search and forms.
  if (scrollHeader) return (
    <Screen maxWidth="6xl" header={back}>
      <ScrollView ref={panel} className="min-h-0 flex-1" {...keyboard} contentContainerClassName="pb-20">
        <View ref={panelContent} collapsable={false} className={`px-4 sm:px-7 ${compact ? 'gap-1.5 pt-1.5' : 'gap-3'}`}>
          {header}
          {matches}
          {details}
        </View>
      </ScrollView>
    </Screen>
  );

  return (
    <Screen maxWidth="6xl" header={back}>
      {wide ? <View className="px-4 sm:px-7">{title}</View> : null}
      <View className={`min-h-0 flex-1 px-4 sm:px-7 ${wide ? 'flex-row gap-8' : compact ? 'gap-1.5 pt-1.5' : 'gap-3'}`}>
        {header}
        {matches ? (
          <ScrollView className="min-w-0 flex-1" {...keyboard} contentContainerClassName="pb-20">
            {matches}
          </ScrollView>
        ) : null}
        <ScrollView key={current.key} ref={panel} className={searching ? 'hidden' : 'min-w-0 flex-1'}
          {...keyboard} contentContainerClassName="pb-20">
          <View ref={panelContent} collapsable={false}>{details}</View>
        </ScrollView>
      </View>
    </Screen>
  );
}
