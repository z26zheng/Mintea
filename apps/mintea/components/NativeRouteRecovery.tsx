import { useNavigation, useRouter, useSegments, type ErrorBoundaryProps } from 'expo-router';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { canRecoverToProfile, profileIdentityHref } from '../lib/appDestinations';
import { isSupabaseConfigured } from '../lib/supabase';

type Action = { label: string; run: () => void };

// Keep this independent of auth, the query cache and our theme provider.
// Never render the exception, route, or parameters on a shared phone.
function Recovery({ actions, root = false }: { actions: Action[]; root?: boolean }) {
  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24 }}>
        <View className="w-full max-w-md gap-4 self-center">
          <Text accessibilityRole="header" aria-level={1} className="text-3xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">
            {root ? 'Mintea couldn’t open' : 'This screen couldn’t open'}
          </Text>
          <Text accessibilityRole="alert" className="text-base leading-6 text-ink-600 dark:text-ink-300">
            {root ? 'Try again. If Mintea still won’t open, close the app and reopen it. ' : ''}
            Unsaved edits may be lost. If you were saving a change, check whether it was recorded before saving again.
          </Text>
          <View className="gap-2">
            {actions.map(({ label, run }, index) => (
              <Pressable key={label} accessibilityRole="button" onPress={run}
                className={`min-h-12 items-center justify-center rounded-2xl px-4 py-3 active:opacity-70 ${index === 0
                  ? 'bg-mint-700 dark:bg-mint-300' : 'border border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900'}`}>
                <Text className={`text-center text-base font-semibold ${index === 0
                  ? 'text-white dark:text-ink-950' : 'text-mint-800 dark:text-mint-200'}`}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export function NativeRootRecovery({ retry }: ErrorBoundaryProps) {
  return (
    <SafeAreaProvider>
      <Recovery root actions={[{ label: 'Try again', run: () => { void retry(); } }]} />
    </SafeAreaProvider>
  );
}

export function NativeScreenError({ error, retry }: ErrorBoundaryProps) {
  const router = useRouter();
  const navigation = useNavigation();
  const segments: readonly string[] = useSegments();
  // The surrounding calendar boundary has its own targeted recovery.
  if (error?.name === 'ReportingTimeZoneError') throw error;
  const [section, page] = segments;
  const action = (label: string, run: () => void): Action => ({
    label, run: () => { if (navigation.isFocused()) run(); },
  });
  const actions = [action('Try again', () => { void retry(); })];
  if (router.canGoBack()) actions.push(action('Go back', () => {
    if (router.canGoBack()) router.back();
  }));
  if (isSupabaseConfigured && canRecoverToProfile(segments)) {
    // Go through the normal lock and access checks, including on a deep link.
    actions.push(action('Open Profile', () => router.navigate(profileIdentityHref)));
  } else if (!section || section === 'index' || section === '(auth)' || section === 'security' ||
    (section === 'family' && page === 'accept')) {
    actions.push(action('Open Mintea Help', () => router.replace('/help')));
  } else {
    actions.push(action('Go to Mintea home', () => router.replace('/')));
  }
  return <Recovery actions={actions} />;
}
