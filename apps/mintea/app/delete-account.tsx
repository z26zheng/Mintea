import { useCallback, useRef, type ReactNode } from 'react';
import { useFocusEffect } from 'expo-router';
import { AccessibilityInfo, Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PublicResourceHeader, PublicResourceLink, PublicSupportContact, publicMuted } from '../components/PublicResources';
import { useAuth } from '../lib/auth';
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
              className={`font-semibold tracking-tight text-ink-950 dark:text-ink-50 ${desktop ? 'text-[54px] leading-[57px]' : 'text-[34px] leading-[39px]'}`}>
              {page.heading}
            </Text>
            <Paragraph>{page.description}</Paragraph>
            {isSupabaseConfigured ? <ReviewLink /> : <Paragraph>To open the review, use the Mintea app or website where you created your account.</Paragraph>}
            <View className="flex-row flex-wrap gap-x-2">
              <PublicResourceLink href="/privacy" label="Privacy and data" />
              <PublicResourceLink href={{ pathname: '/help', params: { topic: 'sign-in' } }} label="Sign-in help" />
            </View>
          </View>

          <View className={`gap-6 rounded-[22px] border border-ink-200 bg-white p-5 dark:border-ink-800 dark:bg-ink-900 sm:p-7 ${desktop ? 'min-w-0 flex-1' : ''}`}>
            {deletionSections.map(({ title, paragraphs }) => (
              <DeletionSection title={title} key={title}>
                {paragraphs.map((paragraph) => <Paragraph key={paragraph}>{paragraph}</Paragraph>)}
              </DeletionSection>
            ))}
            <PublicSupportContact kind="delete-account" />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
