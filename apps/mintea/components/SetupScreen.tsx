import { useState, type ReactNode } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Link } from 'expo-router';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '../lib/theme';
import { MinteaLockup } from './BrandMark';

const mintArtwork = require('../public/static/landing/ritual-mint-tea-v1.webp');
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 focus-visible:ring-offset-2 dark:focus-visible:ring-mint-300 dark:focus-visible:ring-offset-ink-950';

function SetupStep({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="gap-1">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-100">{title}</Text>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{children}</Text>
    </View>
  );
}

function DeveloperSetup() {
  const [expanded, setExpanded] = useState(false);
  const { colors } = useTheme();

  return (
    <View className="gap-2">
      <Pressable
        accessibilityRole="button"
        aria-expanded={expanded}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((previous) => !previous)}
        className={`min-h-11 flex-row items-center gap-2 self-start rounded-lg px-2 ${focus}`}
      >
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">Developer setup</Text>
        <Ionicons aria-hidden name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.accent} size={16} accessible={false} />
      </Pressable>
      {expanded ? (
        <View className="gap-4 rounded-2xl border border-ink-200 bg-white p-4 dark:border-ink-800 dark:bg-ink-900">
          <SetupStep title="1. Configure the client">
            Copy apps/mintea/.env.example to apps/mintea/.env.local. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY
            using the project URL and public anon key. For the shared dev project, follow the onboarding in CONTRIBUTING.md.
          </SetupStep>
          <SetupStep title="2. Prepare your own Supabase project">
            If you created a project, link it with supabase link and apply the schema with supabase db push.
            CONTRIBUTING.md covers optional bank-linking setup.
          </SetupStep>
          <SetupStep title="3. Restart the bundler">
            Restart Expo to load the client settings.
          </SetupStep>
        </View>
      ) : null}
    </View>
  );
}

/** Offer a local sample household when the build has no Supabase client. */
export function SetupScreen() {
  const { colors, isDark } = useTheme();

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView contentContainerClassName="grow">
        <View className="w-full max-w-[1144px] grow justify-center gap-6 self-center px-5 py-6 sm:gap-8 sm:px-8 md:px-12">
          <MinteaLockup compact />
          <View className="gap-7 md:flex-row md:gap-10 lg:gap-16">
            <View className="justify-center gap-5 md:min-w-0 md:flex-1">
              <Text
                accessibilityRole="header" aria-level={1}
                className="text-[44px] font-display web:font-bold leading-[47px] tracking-[-1.8px] text-ink-950 dark:text-ink-50 lg:text-[64px] lg:leading-[67px] lg:tracking-[-2.7px]"
              >
                Explore a sample <Text className="font-editorial web:font-normal web:italic text-mint-800 dark:text-mint-300">household.</Text>
              </Text>
              <Text className="max-w-sm text-base leading-6 text-ink-600 dark:text-ink-300 sm:text-lg sm:leading-7">
                Categorize a purchase, adjust a budget, or see how a monthly contribution changes a savings goal.
              </Text>
              <Link href="/preview" push asChild>
                <Pressable
                  accessibilityRole="link"
                  className={`min-h-[54px] flex-row items-center justify-center gap-3 rounded-full bg-mint-800 px-5 py-3 hover:bg-mint-700 active:bg-mint-900 dark:bg-mint-300 dark:hover:bg-mint-200 sm:self-start ${focus}`}
                >
                  <Text className="text-center text-base font-semibold text-white dark:text-mint-950">Open interactive demo</Text>
                  <Ionicons aria-hidden name="arrow-forward" size={18} color={isDark ? colors.background : colors.surface} accessible={false} />
                </Pressable>
              </Link>
              <View className="max-w-sm flex-row items-start gap-2">
                <Ionicons aria-hidden name="lock-closed-outline" size={16} color={colors.textMuted} accessible={false} />
                <Text className="min-w-0 flex-1 text-sm leading-5 text-ink-600 dark:text-ink-300">
                  Fictional data. No sign-in or bank connection. Demo changes are discarded on exit.
                </Text>
              </View>
            </View>
            <View className="min-h-[212px] overflow-hidden rounded-[28px] bg-mint-200 sm:min-h-[280px] md:min-h-[356px] md:flex-1 lg:min-h-[448px]">
              <Image source={mintArtwork} resizeMode="cover" accessible={false} importantForAccessibility="no"
                accessibilityIgnoresInvertColors className="absolute right-0 top-0 h-full w-[170%] dark:opacity-60" />
            </View>
          </View>
          <View className="gap-2 border-t border-ink-200 pt-4 dark:border-ink-800 sm:pt-5">
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Personal accounts are unavailable in this build.</Text>
            <View className="flex-row flex-wrap gap-x-5">
              <Link href="/help" className={`py-3 text-sm font-semibold text-mint-800 dark:text-mint-300 ${focus}`}>Help</Link>
              <Link href="/privacy" className={`py-3 text-sm font-semibold text-mint-800 dark:text-mint-300 ${focus}`}>Privacy policy</Link>
            </View>
            {__DEV__ ? <DeveloperSetup /> : null}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
