import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  AccessibilityInfo, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAuth } from '../lib/auth';
import { formKeyboardDismissMode, formSubmitProps } from '../lib/formKeyboard';
import { guideResults, guideTopic, type GuideKind, type GuideTopic } from '../lib/guideTopics';
import { useRememberRouteModal } from '../lib/routeModal';
import { isSupabaseConfigured } from '../lib/supabase';
import { useTheme } from '../lib/theme';
import { useDismiss } from '../lib/useDismiss';
import { workspaceCommands } from '../lib/workspaceCommands';
import { MinteaLockup } from './BrandMark';
import { DecorativeIcon } from './ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const muted = 'text-ink-600 dark:text-ink-300';
const accent = 'text-mint-800 dark:text-mint-300';

export function Guide({ kind }: { kind: GuideKind }) {
  const { topic } = useLocalSearchParams<{ topic?: string | string[] }>();
  const initial = guideTopic(kind, topic);
  const props = { kind, initial };
  // These routes also work in a demo-only build and during account recovery.
  return isSupabaseConfigured
    ? <ConfiguredGuide key={initial?.id} {...props} />
    : <GuideBody key={initial?.id} {...props} canOpenAccount={false} />;
}

type GuideProps = { kind: GuideKind; initial: GuideTopic | undefined };

function ConfiguredGuide(props: GuideProps) {
  const { session, isRecoveringPassword, mfaStatus, isLoading } = useAuth();
  return <GuideBody {...props} key={session?.user.id}
    canOpenAccount={Boolean(session && !isLoading && !isRecoveringPassword && mfaStatus === 'ready')} />;
}

function GuideBody({ kind, initial, canOpenAccount }: GuideProps & { canOpenAccount: boolean }) {
  const router = useRouter();
  const dismiss = useDismiss('/');
  const remember = useRememberRouteModal();
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const desktop = width / Math.max(1, fontScale) >= 920;
  const privacy = kind === 'privacy';
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(initial?.id ?? null);
  const id = useId();
  const title = useRef<Text>(null);
  const search = useRef<TextInput>(null);
  const controls = useRef(new Map<string, View>());
  const [requested, setRequested] = useState<string | null>(null);
  const entries = useMemo(() => {
    const results = guideResults(kind, query);
    return initial && !query.trim() ? [initial, ...results.filter((item) => item !== initial)] : results;
  }, [initial, kind, query]);
  const groups = [...new Set(entries.map((item) => item.group))];

  function update(value: string) {
    setQuery(value);
    setExpanded(null);
    setRequested(null);
  }

  // Move to the question only on a deliberate submission. Typing keeps the cursor in search.
  useLayoutEffect(() => {
    if (!requested) return;
    const control = controls.current.get(requested);
    if (control) {
      if (Platform.OS === 'web') control.focus();
      else AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
    }
    setRequested(null);
  }, [requested]);

  const entered = useRef(false);
  useFocusEffect(useCallback(() => {
    if (entered.current) return;
    const frame = requestAnimationFrame(() => {
      entered.current = true;
      if (!title.current) return;
      if (Platform.OS !== 'web') AccessibilityInfo.sendAccessibilityEvent(title.current, 'focus');
      else if (document.activeElement === document.body) title.current.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []));

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web') return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.repeat || event.defaultPrevented) return;
      event.preventDefault();
      if (expanded) {
        controls.current.get(expanded)?.focus();
        setExpanded(null);
      } else if (query) {
        update('');
        search.current?.focus();
      } else dismiss();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [dismiss, expanded, query]));

  function question(entry: GuideTopic, index: number) {
    const open = expanded === entry.id;
    const answerId = id + entry.id;
    const action = canOpenAccount ? workspaceCommands.find((item) => item.id === entry.command) : null;
    return (
      <View key={entry.id} className={index ? 'border-t border-ink-200 dark:border-ink-800' : ''}>
        <Pressable ref={(node) => { if (node) controls.current.set(entry.id, node); else controls.current.delete(entry.id); }}
          accessibilityRole="button" accessibilityLabel={entry.title} accessibilityState={{ expanded: open }}
          aria-expanded={open} aria-controls={open ? answerId : undefined}
          onPress={() => { Keyboard.dismiss(); setExpanded(open ? null : entry.id); }}
          className={`min-h-16 flex-row items-center gap-4 px-4 py-4 hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 dark:active:bg-ink-800 sm:px-6 ${focus}`}>
          <Text className={`min-w-0 flex-1 text-base font-semibold leading-6 tracking-tight ${open ? accent : 'text-ink-900 dark:text-ink-50'}`}>{entry.title}</Text>
          <DecorativeIcon name={open ? 'remove' : 'add'} color={colors.accent} size={21} />
        </Pressable>
        {open ? (
          <View nativeID={answerId} className="gap-3 px-4 pb-5 sm:px-6">
            {entry.paragraphs.map((paragraph) => (
              <Text selectable key={paragraph} className={`text-base leading-6 ${muted}`}>{paragraph}</Text>
            ))}
            {action ? (
              <Link href={action.href} asChild>
                <Pressable accessibilityRole="link" accessibilityLabel={action.label}
                  onPress={(event) => {
                    const path = typeof action.href === 'string' ? action.href : action.href.pathname;
                    if (!path.startsWith('/(tabs)/')) remember(action.href, event.currentTarget, () => controls.current.get(entry.id));
                  }}
                  className={`min-h-11 max-w-full flex-row items-center gap-2 self-start rounded-lg px-1 ${focus}`}>
                  <Text className={`shrink text-base font-semibold ${accent}`}>{action.label}</Text>
                  <DecorativeIcon name="arrow-forward" color={colors.accent} size={17} />
                </Pressable>
              </Link>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950">
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View className="border-b border-ink-200 dark:border-ink-800">
          <View className="w-full max-w-[1136px] flex-row flex-wrap items-center justify-between gap-2 self-center px-4 py-3 sm:px-8">
            <MinteaLockup compact />
            <Pressable accessibilityRole="button" accessibilityLabel={privacy ? 'Close privacy and data' : 'Close help'}
              onPress={dismiss} className={`min-h-11 min-w-11 items-center justify-center rounded-full bg-ink-100 hover:bg-ink-200 dark:bg-ink-800 dark:hover:bg-ink-700 ${focus}`}>
              <DecorativeIcon name="close" color={colors.textMuted} size={21} />
            </Pressable>
          </View>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}
          contentContainerClassName="pb-12">
          <View className={`w-full max-w-[1136px] self-center px-4 sm:px-8 ${desktop ? 'flex-row items-start gap-14 pt-14' : 'max-w-[740px] gap-5 pt-6'}`}>
            <View className={desktop ? 'w-[36%] gap-4' : 'gap-3'}>
              <Text ref={title} accessibilityRole="header" aria-level={1} tabIndex={-1}
                className={`font-semibold tracking-tight text-ink-950 dark:text-ink-50 ${desktop ? 'text-[54px] leading-[57px]' : 'text-[34px] leading-[39px]'}`}>
                {privacy ? 'Privacy and ' : 'How can we '}<Text className={accent}>{privacy ? 'data' : 'help?'}</Text>
              </Text>
              <Text className={`text-base leading-6 ${muted}`}>
                {privacy ? 'See who can view your records and how to change what you share.' : 'Find a task, check a number or get back into your account.'}
              </Text>
              <View className="mt-1 min-h-14 flex-row items-center gap-2 rounded-2xl border border-ink-200 bg-white pl-4 pr-1 dark:border-ink-700 dark:bg-ink-900">
                <DecorativeIcon name="search-outline" size={20} color={colors.accent} />
                <TextInput accessibilityLabel={privacy ? 'Search privacy and data' : 'Search help'} ref={search}
                  placeholder={privacy ? 'Try “Family” or “delete”' : 'Try “refund” or “password”'} placeholderTextColor={colors.textMuted}
                  autoComplete="off" autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={120}
                  value={query} onChangeText={update} returnKeyType="search" {...formSubmitProps(Platform.OS, 'submit')}
                  onSubmitEditing={() => {
                    const first = entries[0];
                    if (!first) return;
                    if (Platform.OS !== 'web') Keyboard.dismiss();
                    setExpanded(first.id);
                    setRequested(first.id);
                  }}
                  className={`min-h-12 min-w-0 flex-1 rounded-lg px-1 text-base text-ink-950 dark:text-ink-50 ${focus}`} />
                {query ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => { update(''); search.current?.focus(); }}
                    className={`h-11 w-11 items-center justify-center rounded-full ${focus}`}>
                    <DecorativeIcon name="close-circle" size={19} color={colors.textMuted} />
                  </Pressable>
                ) : null}
              </View>
              <View className="flex-row flex-wrap items-center justify-between gap-x-4">
                <Text accessibilityLiveRegion="polite" className={`text-sm leading-5 ${muted}`}>
                  {query.trim() ? entries.length + (entries.length === 1 ? ' answer' : ' answers') : 'Searches stay on this device.'}
                </Text>
                <Pressable accessibilityRole="link" onPress={() => router.replace(privacy ? '/help' : '/privacy')}
                  className={`min-h-11 flex-row items-center gap-1 self-start rounded-lg px-1 ${focus}`}>
                  <Text className={`text-sm font-semibold ${accent}`}>{privacy ? 'All help' : 'Privacy and data'}</Text>
                  <DecorativeIcon name="arrow-forward" size={15} color={colors.accent} />
                </Pressable>
              </View>
            </View>
            <View className={`gap-7 ${desktop ? 'min-w-0 flex-1' : ''}`}>
              {!entries.length ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold text-ink-900 dark:text-ink-50">No matching answers</Text>
                  <Text className={`text-base leading-6 ${muted}`}>Try a shorter term or clear the search to browse every question.</Text>
                  <Pressable accessibilityRole="button" onPress={() => { update(''); search.current?.focus(); }}
                    className={`min-h-11 justify-center self-start rounded-lg px-1 ${focus}`}>
                    <Text className={`font-semibold ${accent}`}>Browse all questions</Text>
                  </Pressable>
                </View>
              ) : groups.map((group) => (
                <View key={group} className="gap-3">
                  <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">{group}</Text>
                  <View className="overflow-hidden rounded-[22px] border border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
                    {entries.filter((entry) => entry.group === group).map(question)}
                  </View>
                </View>
              ))}
              {!privacy ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Something isn’t working?</Text>
                  <Text className={`text-base leading-6 ${muted}`}>You can check for known issues on GitHub. The discussion is public. Keep financial details, screenshots, email addresses and sign-in links out of public reports.</Text>
                  <Link href="https://github.com/z26zheng/Mintea/issues" target="_blank" rel="noopener noreferrer"
                    className={`self-start rounded-lg py-3 text-base font-semibold ${accent} ${focus}`}>View public issues ↗</Link>
                </View>
              ) : null}
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
