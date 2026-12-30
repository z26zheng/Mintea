import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFocusEffect, useIsFocused } from 'expo-router';
import { AccessibilityInfo, Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';

import { PublicResourceHeader, PublicResourceLink, PublicSupportContact, publicMuted } from '../components/PublicResources';
import { Button } from '../components/ui';
import { useAuth } from '../lib/auth';
import { checkDeletionReceipt, deletionReceiptLogin, forgetDeletionReceipt, readDeletionReceiptDetails } from '../lib/deletionReceipt';
import { removeDevicePlans } from '../lib/usePlanningWorkspace';
import { withRequestDeadline } from '../lib/requestDeadline';
import { deletionSections, publicResources } from '../lib/publicResources';
import { isSupabaseConfigured } from '../lib/supabase';
import { useDismiss } from '../lib/useDismiss';

function ReviewLink() {
  const { authTask } = useAuth();
  return <PublicResourceLink href="/security/delete-account" label="Open deletion review" primary
    onPress={authTask.requestDeletionReview} />;
}

function DeletionSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="gap-2">
      <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">{title}</Text>
      {children}
    </View>
  );
}

function Paragraph({ children }: { children: ReactNode }) {
  return <Text selectable className={`text-base leading-6 ${publicMuted}`}>{children}</Text>;
}

function DeletionReceiptCheck() {
  const { session, sessionScope, isLoading, signInRestore } = useAuth();
  const queries = useQueryClient();
  const focused = useIsFocused();
  const login = deletionReceiptLogin(session);
  const allowed = focused && !isLoading && !signInRestore && (!session || login !== null);
  const view = useMemo(() => ({}), [allowed, sessionScope, login, session?.user.id]);
  const current = useRef(view);
  current.current = view;
  const pending = useRef<{ view: object; controller: AbortController } | null>(null);
  const [result, setResult] = useState<{ view: object; message: string; verified?: boolean; retryCleanup?: boolean } | null>(null);

  useFocusEffect(useCallback(() => () => {
    if (pending.current?.view !== view) return;
    pending.current.controller.abort();
    pending.current = null;
  }, [view]));

  async function check() {
    if (!allowed || current.current !== view || pending.current?.view === view) return;
    const attempt = { view, controller: new AbortController() };
    pending.current = attempt;
    const isCurrent = () => current.current === view && pending.current === attempt;
    const failure = 'Couldn’t check deletion status. Try again.';
    const read = () => withRequestDeadline(() => readDeletionReceiptDetails(login), failure, 3_000, attempt.controller);
    setResult({ view, message: 'Checking deletion status…' });
    try {
      const saved = await read();
      if (!isCurrent()) return;
      if (!saved || (session && saved.plans && saved.plans.userId !== session.user.id)) {
        setResult({ view, message: 'There’s no recent deletion receipt saved here. Check from the tab or device you used to request deletion.' });
        return;
      }
      const { token, plans } = saved;
      const verified = await withRequestDeadline((signal) => checkDeletionReceipt(token, signal), failure, 15_000, attempt.controller);
      if (!isCurrent()) return;
      const currentReceipt = await read();
      if (!isCurrent()) return;
      if (currentReceipt?.token !== token || currentReceipt.plans?.userId !== plans?.userId ||
          currentReceipt.plans?.householdId !== plans?.householdId) {
        setResult({ view, message: 'This deletion receipt is no longer available.' });
        return;
      }
      if (!verified) {
        setResult({ view, message: 'Mintea hasn’t verified that your deletion finished. Check again later. If you can still sign in, open your deletion review.' });
        return;
      }
      const confirmed = 'Your Mintea account was deleted.';
      let message = confirmed;
      if (Platform.OS !== 'web') {
        if (plans) {
          setResult({ view, message: confirmed + ' Clearing saved plans from this device…' });
          try {
            await withRequestDeadline(() => removeDevicePlans(plans.userId, plans.householdId, queries),
              failure, 10_000, attempt.controller);
          } catch {
            if (isCurrent()) setResult({ view, retryCleanup: true,
              message: confirmed + ' Mintea couldn’t confirm removal of saved plans. Unlock this device and try again before signing in.' });
            return;
          }
          if (!isCurrent()) return;
          message += plans.householdId ? ' Saved goals and cash flow scenarios were cleared from this device.'
            : ' Current plans were cleared. Older copies may remain on this device.';
        } else message += ' Mintea couldn’t check for saved plans on this device. Contact support if you need help.';
      }
      setResult({ view, verified: true, message });
      void forgetDeletionReceipt(token).catch(() => {});
    } catch {
      if (isCurrent()) setResult({ view, message: failure });
    } finally {
      if (isCurrent()) pending.current = null;
    }
  }

  if (!allowed) return null;
  const status = result?.view === view ? result : null;
  return (
    <DeletionSection title="Check a recent deletion">
      <Paragraph>Use the same browser tab or device where you requested deletion.</Paragraph>
      {Platform.OS !== 'web' ? <Paragraph>After confirming deletion, Mintea also tries to clear that account’s saved plans from this device.</Paragraph> : null}
      {status ? <Text accessibilityLiveRegion="polite" className={`text-base leading-6 ${publicMuted}`}>{status.message}</Text> : null}
      {!status?.verified ? <Button label={status?.retryCleanup ? 'Retry device cleanup' : 'Check deletion status'} variant="secondary" className="self-start"
        loading={pending.current?.view === view} onPress={() => { void check(); }} /> : null}
    </DeletionSection>
  );
}

export default function DeleteAccountInformation() {
  const dismiss = useDismiss('/privacy');
  const heading = useRef<Text>(null);
  const entered = useRef(false);
  const { width, fontScale } = useWindowDimensions();
  const desktop = width / Math.max(1, fontScale) >= 920;
  const page = publicResources['delete-account'];

  useFocusEffect(useCallback(() => {
    if (entered.current) return;
    const frame = requestAnimationFrame(() => {
      entered.current = true;
      if (!heading.current) return;
      if (Platform.OS === 'web') {
        const active = document.activeElement;
        if (active === document.body || active?.matches('main.mintea-detail-scene')) heading.current.focus();
      } else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, []));

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950">
      <PublicResourceHeader label="Close account deletion information" onClose={dismiss} />
      <ScrollView contentContainerClassName="pb-12">
        <View className={`w-full max-w-[1136px] self-center px-4 sm:px-8 ${desktop ? 'flex-row items-start gap-14 pt-14' : 'max-w-[740px] gap-6 pt-6'}`}>
          <View className={desktop ? 'w-[36%] gap-4' : 'gap-3'}>
            <Text ref={heading} accessibilityRole="header" aria-level={1} tabIndex={-1}
              className={`font-display web:font-bold tracking-[-1.2px] text-ink-950 dark:text-ink-50 ${desktop ? 'text-[54px] leading-[57px]' : 'text-[34px] leading-[39px]'}`}>
              {page.heading}
            </Text>
            <Paragraph>{page.description}</Paragraph>
            {isSupabaseConfigured ? <ReviewLink /> : <Paragraph>To open the review, use the Mintea app or website where you created your account.</Paragraph>}
            <View className="flex-row flex-wrap gap-x-2">
              <PublicResourceLink href="/privacy" label="Privacy policy" />
              <PublicResourceLink href={{ pathname: '/help', params: { topic: 'sign-in' } }} label="Sign-in help" />
            </View>
            <PublicSupportContact kind="delete-account" />
          </View>

          <View className={`gap-6 rounded-[22px] border border-ink-200 bg-white p-5 dark:border-ink-800 dark:bg-ink-900 sm:p-7 ${desktop ? 'min-w-0 flex-1' : ''}`}>
            {deletionSections.map(({ title, paragraphs }) => (
              <DeletionSection title={title} key={title}>
                {paragraphs.map((paragraph) => <Paragraph key={paragraph}>{paragraph}</Paragraph>)}
              </DeletionSection>
            ))}
            {isSupabaseConfigured ? <DeletionReceiptCheck /> : null}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
