import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useFocusEffect, useLocalSearchParams } from 'expo-router';
import Constants from 'expo-constants';
import {
  AccessibilityInfo, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { creditProtectionDirectory, creditReportSite, creditScoreGuideSite } from '@mintea/core';

import { useAuth } from '../lib/auth';
import { formKeyboardDismissMode, formSubmitProps } from '../lib/formKeyboard';
import { guideResults, guideTopic, type GuideKind, type GuideTopic } from '../lib/guideTopics';
import { privacyPolicyRevision, publicIssueScope, publicIssueTracker, publicResources } from '../lib/publicResources';
import { useRememberRouteModal } from '../lib/routeModal';
import { allowsSimplefinActivity } from '../lib/simplefin';
import { isSupabaseConfigured } from '../lib/supabase';
import { useTheme } from '../lib/theme';
import { useDismiss } from '../lib/useDismiss';
import { workspaceCommands } from '../lib/workspaceCommands';
import { BillPrivateRequest } from './BillPrivateRequest';
import { BillProviderDirectory, PublicBillGuideLink } from './BillProviderDirectory';
import { OfficialLink } from './credit/CreditParts';
import { PublicResourceHeader, PublicResourceLink, PublicSupportContact, publicFocus as focus, publicMuted as muted, publicAccent as accent } from './PublicResources';
import { DecorativeIcon } from './ui';

export function Guide({ kind }: { kind: GuideKind }) {
  const { topic, from, task } = useLocalSearchParams<{ topic?: string | string[]; from?: string | string[]; task?: string }>();
  const simplefinActivityAllowed = allowsSimplefinActivity(Platform.OS, Constants.expoConfig?.extra?.nativeSimplefin);
  const initial = guideTopic(kind, topic, simplefinActivityAllowed);
  const props = { kind, initial, simplefinActivityAllowed, fromVerification: kind === 'help' && from === 'verification',
    webSignInTask: kind === 'help' && topic === 'sign-in' && typeof task === 'string' ? task : undefined };
  // These routes also work in a demo-only build and during account recovery.
  return isSupabaseConfigured
    ? <ConfiguredGuide key={initial?.id} {...props} />
    : <GuideBody key={initial?.id} {...props} canOpenAccount={false} canOpenSample />;
}

type GuideProps = {
  kind: GuideKind; initial: GuideTopic | undefined; fromVerification: boolean; simplefinActivityAllowed: boolean;
  webSignInTask: string | undefined;
};

function ConfiguredGuide(props: GuideProps) {
  const {
    session, isRecoveringPassword, mfaStatus, isLoading, retainingSession, queryViewer,
    isSigningOut, verificationExit, signInRestore, authReturn, authTask, linkError, resumedInvite, familySwitch,
  } = useAuth();
  const signInAction = isLoading || retainingSession ? undefined
    : !session ? 'reset' : mfaStatus !== 'ready' ? 'verify'
    : isRecoveringPassword ? 'finish-reset' : undefined;
  const task = Platform.OS === 'web' ? props.webSignInTask : undefined;
  const deletionTask = task && authTask.canUseDeletionRecoveryTask(task) ? task : undefined;
  useFocusEffect(useCallback(() => {
    if (!task) return;
    return () => {
      requestAnimationFrame(() => authTask.leaveWebSignIn(task, window.location));
    };
  }, [authTask, task]));
  const canOpenAccount = Boolean(session && !isLoading && !retainingSession && !isRecoveringPassword && mfaStatus === 'ready');
  const canOpenSample = !session && !isLoading && !retainingSession && !props.fromVerification;
  // Only a direct Help visit needs a destination. Leave verification and
  // unfinished account flows to their usual routes.
  const returnToOverview = props.kind === 'help' && !props.fromVerification &&
    canOpenAccount && !!queryViewer && queryViewer === session?.user.id &&
    !isSigningOut && !verificationExit && !signInRestore && !linkError && !resumedInvite && !familySwitch &&
    !authReturn?.invite && !authReturn?.reviewFamily &&
    !authTask.peek() && !authTask.signInStatus();
  return <GuideBody {...props} key={session?.user.id}
    signInAction={signInAction} canOpenAccount={canOpenAccount} canOpenSample={canOpenSample} returnToOverview={returnToOverview}
    deletionTask={deletionTask} />;
}

function GuideBody({ kind, initial, fromVerification, simplefinActivityAllowed, canOpenAccount, canOpenSample, returnToOverview,
  signInAction, deletionTask }: GuideProps & {
  canOpenAccount: boolean; canOpenSample: boolean; returnToOverview?: boolean; signInAction?: 'reset' | 'verify' | 'finish-reset' | undefined;
  deletionTask?: string | undefined;
}) {
  const dismiss = useDismiss(returnToOverview ? '/(tabs)/dashboard' : '/');
  // Return to the original screen so it can resume its invitation or recovery.
  const continueVerification = useDismiss('/(auth)/verify-mfa');
  const remember = useRememberRouteModal();
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const desktop = width / Math.max(1, fontScale) >= 920;
  const privacy = kind === 'privacy';
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(initial?.id ?? null);
  const id = useId();
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const title = useRef<Text>(null);
  const search = useRef<TextInput>(null);
  const controls = useRef(new Map<string, View>());
  const [requested, setRequested] = useState<string | null>(null);
  const entries = useMemo(() => {
    const results = guideResults(kind, query, simplefinActivityAllowed);
    return initial && !query.trim() ? [initial, ...results.filter((item) => item !== initial)] : results;
  }, [initial, kind, query, simplefinActivityAllowed]);
  const groups = [...new Set(entries.map((item) => item.group))];
  const resultsFirst = !desktop && query.trim().length > 0 && entries.length > 0;

  function update(value: string) {
    setQuery(value);
    setExpanded(null);
    setRequested(null);
  }

  // Focusing a question alone can leave the entire answer below the fold.
  // Reveal only a direct topic link or a submitted search, never each keystroke.
  const revealQuestion = useCallback((topic: string) => {
    const control = controls.current.get(topic);
    if (!control) return;
    if (Platform.OS === 'web') {
      const target = control as unknown as HTMLElement;
      target.focus({ preventScroll: true });
      if (document.activeElement === target) target.scrollIntoView({ block: 'start', behavior: 'instant' });
    } else {
      AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
      if (!content.current) return;
      control.measureLayout(content.current, (_left, top) => {
        if (controls.current.get(topic) === control) scroll.current?.scrollTo({ y: Math.max(0, top), animated: false });
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!requested) return;
    revealQuestion(requested);
    setRequested(null);
  }, [requested, revealQuestion]);

  const entered = useRef(false);
  useFocusEffect(useCallback(() => {
    if (entered.current) return;
    const frame = requestAnimationFrame(() => {
      entered.current = true;
      if (!title.current) return;
      if (Platform.OS === 'web' && document.activeElement !== document.body &&
          (content.current as unknown as HTMLElement | null)?.contains(document.activeElement)) return;
      if (initial && controls.current.has(initial.id)) revealQuestion(initial.id);
      else if (Platform.OS !== 'web') AccessibilityInfo.sendAccessibilityEvent(title.current, 'focus');
      else if (document.activeElement === document.body) title.current.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [initial, revealQuestion]));

  const escape = useCallback((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return;
    event.preventDefault();
    if (expanded) {
      controls.current.get(expanded)?.focus();
      setExpanded(null);
    } else if (query) {
      update('');
      search.current?.focus();
    } else dismiss();
  }, [dismiss, expanded, query]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web') return;
    // The inline follow-up and its date picker handle Escape at the target.
    // Collapse the article only if no nested control consumed the key.
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [escape]));

  function question(entry: GuideTopic, index: number) {
    const open = expanded === entry.id;
    const answerId = id + entry.id;
    const action = canOpenAccount ? workspaceCommands.find((item) => item.id === entry.command) : null;
    const actionLabel = entry.billGuide === 'cancel' ? 'View active subscriptions'
      : entry.billGuide === 'negotiate' ? 'View tracked bills' : action?.label;
    return (
      <View key={entry.id} className={index ? 'border-t border-ink-200 dark:border-ink-800' : ''}>
        <Pressable ref={(node) => { if (node) controls.current.set(entry.id, node); else controls.current.delete(entry.id); }}
          accessibilityRole="button" accessibilityLabel={entry.title} accessibilityState={{ expanded: open }}
          aria-expanded={open} aria-controls={open ? answerId : undefined}
          onPress={() => { Keyboard.dismiss(); setExpanded(open ? null : entry.id); }}
          className={`min-h-[64px] flex-row items-center gap-[16px] px-[16px] py-[16px] hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 dark:active:bg-ink-800 sm:px-6 ${focus}`}>
          <Text className={`min-w-0 flex-1 text-base font-semibold leading-6 tracking-tight web:[overflow-wrap:anywhere] ${open ? accent : 'text-ink-900 dark:text-ink-50'}`}>{entry.title}</Text>
          <DecorativeIcon name={open ? 'remove' : 'add'} color={colors.accent} size={21} />
        </Pressable>
        {open ? (
          <View nativeID={answerId} className="gap-3 px-[16px] pb-5 sm:px-6">
            {entry.paragraphs.map((paragraph) => (
              <Text selectable key={paragraph} className={`text-base leading-6 web:[overflow-wrap:anywhere] ${muted}`}>{paragraph}</Text>
            ))}
            {entry.id === 'pricing' && canOpenSample ? <PublicResourceLink href="/preview" label="Try the demo" /> : null}
            {entry.relatedTopics?.map((id) => {
              const related = guideTopic(kind, id, simplefinActivityAllowed);
              return related ? <PublicResourceLink key={id} href={{ pathname: '/help', params: { topic: id } }} label={related.title} /> : null;
            })}
            {entry.id === 'credit-score' ? <OfficialLink url={creditScoreGuideSite} label="Where to get credit scores · CFPB" /> : null}
            {entry.creditReportLinkLabel ? <OfficialLink url={creditReportSite} label={entry.creditReportLinkLabel} /> : null}
            {entry.id === 'credit-protection' ? creditProtectionDirectory.map(({ bureau, links }) => (
              <View key={bureau} className="gap-1">
                <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-900 dark:text-ink-50">{bureau}</Text>
                <View className="flex-row flex-wrap gap-x-2">
                  {links.map(({ label, url }) => <OfficialLink key={url} url={url} label={label} name={`${label} · ${bureau}`} />)}
                </View>
              </View>
            )) : null}
            {entry.billGuide ? (
              <View className="gap-2">
                {entry.billGuide === 'cancel' ? <View className="flex-row flex-wrap gap-1">
                  <PublicBillGuideLink providerId="apple" kind="cancel" />
                  <PublicBillGuideLink providerId="google-play" kind="cancel" />
                </View> : null}
                <BillProviderDirectory kind={entry.billGuide} fullWidth />
                <BillPrivateRequest kind={entry.billGuide} fullWidth />
              </View>
            ) : null}
            {entry.id === 'sign-in' && signInAction === 'reset' ? (
              <PublicResourceLink href={deletionTask ? { pathname: '/(auth)/forgot-password', params: { task: deletionTask } }
                : '/(auth)/forgot-password'} label="Reset your password" />
            ) : null}
            {(entry.id === 'sign-in' || entry.id === 'authenticator') && signInAction === 'verify' ? (
              fromVerification ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Continue sign-in verification" onPress={continueVerification}
                  className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] max-w-full flex-row items-center gap-2 self-start rounded-lg px-3 py-2.5 hover:bg-ink-100 dark:hover:bg-ink-800 ${focus}`}>
                  <Text className={`shrink text-base font-semibold ${accent}`}>Continue sign-in verification</Text>
                  <DecorativeIcon name="arrow-forward" color={colors.accent} size={17} />
                </Pressable>
              ) : <PublicResourceLink href="/(auth)/verify-mfa" label="Continue sign-in verification" />
            ) : null}
            {entry.id === 'sign-in' && signInAction === 'finish-reset' ? (
              <PublicResourceLink href="/(auth)/reset-password" label="Continue password reset" />
            ) : null}
            {action ? (
              <Link href={action.href} asChild>
                <Pressable accessibilityRole="link" accessibilityLabel={actionLabel}
                  onPress={(event) => {
                    const path = typeof action.href === 'string' ? action.href : action.href.pathname;
                    if (!path.startsWith('/(tabs)/')) remember(action.href, event.currentTarget, () => controls.current.get(entry.id));
                  }}
                  className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] max-w-full flex-row items-center gap-2 self-start rounded-lg px-1 ${focus}`}>
                  <Text className={`shrink text-base font-semibold ${accent}`}>{actionLabel}</Text>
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
        <PublicResourceHeader label={privacy ? 'Close privacy policy' : 'Close help'} onClose={dismiss} />
        <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}
          contentContainerClassName="pb-12">
          <View ref={content} collapsable={false} className={`w-full max-w-[1136px] self-center px-[16px] sm:px-8 ${desktop ? 'flex-row items-start gap-14 pt-14' : 'max-w-[740px] gap-5 pt-6'}`}>
            <View className={desktop ? 'w-[36%] gap-4' : 'gap-3'}>
              <Text ref={title} accessibilityRole="header" aria-level={1} tabIndex={-1}
                className={`font-display web:font-bold tracking-[-1.2px] text-ink-950 dark:text-ink-50 ${desktop ? 'text-[54px] leading-[57px]' : 'text-[34px] leading-[39px]'}`}>
                {privacy ? 'Privacy ' : 'Mintea '}<Text className={accent}>{privacy ? 'policy' : 'support'}</Text>
              </Text>
              <Text className={`text-base leading-6 ${muted}`}>
                {publicResources[kind].description}
              </Text>
              {privacy ? <Text selectable className={`text-sm leading-5 ${muted}`}>
                Policy revision {privacyPolicyRevision.displayDate}
              </Text> : null}
              <View className="flex-row flex-wrap gap-x-2">
                {!privacy && initial?.id !== 'sign-in' ? <PublicResourceLink href={{ pathname: '/help', params: { topic: 'sign-in' } }} label="Sign-in help" /> : null}
                <PublicResourceLink href={privacy ? '/help' : '/privacy'} label={privacy ? 'Mintea support' : 'Privacy policy'} />
                <PublicResourceLink href="/terms" label="Connect terms" />
                <PublicResourceLink href="/delete-account" label="Delete account" />
              </View>
              <View className="mt-1 min-h-14 flex-row items-center gap-2 rounded-2xl border border-ink-200 bg-white pl-4 pr-1 dark:border-ink-700 dark:bg-ink-900">
                <DecorativeIcon name="search-outline" size={20} color={colors.accent} />
                <TextInput accessibilityLabel={privacy ? 'Search privacy policy' : 'Search help'} ref={search}
                  placeholder={privacy ? 'Try “Family” or “delete”' : 'Try “refund” or “password”'} placeholderTextColor={colors.textMuted}
                  autoComplete="off" autoCapitalize="none" autoCorrect={false} spellCheck={false} maxLength={120}
                  value={query} onChangeText={update} returnKeyType="search" {...formSubmitProps(Platform.OS, 'submit')}
                  // React Native Web stops keydown at the input before it reaches window.
                  onKeyPress={Platform.OS === 'web' ? (event) => escape(event.nativeEvent as KeyboardEvent) : undefined}
                  onSubmitEditing={() => {
                    const first = entries[0];
                    if (!first) return;
                    if (Platform.OS !== 'web') Keyboard.dismiss();
                    setExpanded(first.id);
                    setRequested(first.id);
                  }}
                  className={`min-h-12 ios:min-h-[44px] android:min-h-[48px] min-w-0 flex-1 rounded-lg px-1 text-base text-ink-950 dark:text-ink-50 ${focus}`} />
                {query ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => { update(''); search.current?.focus(); }}
                    className={`h-11 w-11 ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] items-center justify-center rounded-full ${focus}`}>
                    <DecorativeIcon name="close-circle" size={19} color={colors.textMuted} />
                  </Pressable>
                ) : null}
              </View>
              <Text accessibilityLiveRegion="polite" aria-live="polite" className={`text-sm leading-5 ${muted}`}>
                {query.trim() ? entries.length + (entries.length === 1 ? ' answer' : ' answers') : 'Searches stay on this device.'}
              </Text>
              {!resultsFirst ? <PublicSupportContact kind={kind} /> : null}
            </View>
            <View className={`gap-7 ${desktop ? 'min-w-0 flex-1' : ''}`}>
              {!entries.length ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold text-ink-900 dark:text-ink-50">No matching answers</Text>
                  <Text className={`text-base leading-6 ${muted}`}>Try a shorter term or clear the search to browse every question.</Text>
                  <Pressable accessibilityRole="button" onPress={() => { update(''); search.current?.focus(); }}
                    className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] justify-center self-start rounded-lg px-1 ${focus}`}>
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
              {resultsFirst ? <PublicSupportContact kind={kind} /> : null}
              {!privacy ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Known issues</Text>
                  <Text className={`text-base leading-6 ${muted}`}>{publicIssueScope}</Text>
                  <Link href={publicIssueTracker} target="_blank" rel="noopener noreferrer"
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
