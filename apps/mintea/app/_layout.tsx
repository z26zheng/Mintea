import "../global.css";

import { useEffect, useLayoutEffect, useMemo, type PropsWithChildren } from "react";
import { activateChoiceWithSpace } from "../lib/choiceKeyboard";
import { DarkTheme, DefaultTheme, Redirect, Stack, ThemeProvider as NavigationThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { KeyboardAvoidingView, Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { QueryClient } from "@tanstack/react-query";
import { ReportingTimeZoneBoundary } from "../components/ReportingTimeZoneBoundary";
import { SavedSignInBoundary } from "../components/SavedSignInBoundary";
import { WebDetailScene } from "../components/WebDetailScene";
import { WebDestinationTitle } from "../components/WebDestinationTitle";
import { finishWebStartup, WebRouteRecovery, WebScreenError } from "../components/WebRouteRecovery";
import { NativeRootRecovery, NativeScreenError } from "../components/NativeRouteRecovery";

import { AuthProvider } from "../lib/auth";
import { AccountAccessQueries, AccountAccessScene } from "../lib/accountAccessBoundary";
import { DeviceLockProvider, DeviceLockScene } from "../lib/deviceLock";
import { NativePushProvider } from "../lib/nativePush";
import { supabase } from "../lib/supabase";
import { watchClientNetwork } from "../lib/clientNetwork";
import { ThemeProvider, useTheme } from "../lib/theme";
import { useHomeShortcuts } from "../lib/useHomeShortcuts";
import { createTabRefreshMutationCache } from "../lib/tabRefresh";
import { trackEditorBrowserHistory } from "../lib/transactionEditorExit";

// A failing page can recover inside its navigator. If a layout itself
// fails the outer fallback can't assume a working router or providers.
export const unstable_settings = { screenErrorBoundary: Platform.OS === "web" ? WebScreenError : NativeScreenError };
export const ErrorBoundary = Platform.OS === "web" ? WebRouteRecovery : NativeRootRecovery;

function makeQueryClient() {
  return new QueryClient({
    mutationCache: Platform.OS === "web" ? createTabRefreshMutationCache() : undefined,
    defaultOptions: {
      // Never put an implicit financial write in an offline queue. Local
      // drafts can run, and remote operations must succeed or fail now.
      mutations: { networkMode: "always", retry: false },
      queries: {
        staleTime: 30_000,
        retry: 1,
        // Mobile apps get backgrounded constantly; refetching on every
        // foreground would hammer the API for little benefit.
        refetchOnWindowFocus: false,
      },
    },
  });
}

function ThemedStatusBar() {
  const { isDark } = useTheme();
  return <StatusBar style={isDark ? "light" : "dark"} />;
}

function WebNavigationTheme({ children }: PropsWithChildren) {
  const { colors, isDark } = useTheme();
  // Expo paints its own full-screen background outside the Stack's contentStyle.
  const theme = useMemo(() => ({
    ...(isDark ? DarkTheme : DefaultTheme),
    colors: {
      background: colors.background,
      card: colors.surface,
      text: colors.text,
      border: colors.border,
      primary: colors.accent,
      notification: colors.negative,
    },
  }), [colors, isDark]);
  return <NavigationThemeProvider value={theme}>{children}</NavigationThemeProvider>;
}

function HomeShortcuts() {
  useHomeShortcuts();
  return null;
}

export default function RootLayout() {
  useLayoutEffect(() => {
    if (supabase && Platform.OS === "web" && typeof window !== "undefined") return trackEditorBrowserHistory(window);
  }, []);
  useEffect(() => {
    if (supabase) return watchClientNetwork();
  }, []);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    finishWebStartup();
    window.addEventListener("keydown", activateChoiceWithSpace);
    return () => window.removeEventListener("keydown", activateChoiceWithSpace);
  }, []);

  const stack = (
    <Stack
      screenLayout={({ children, route }) => {
        const guide = ["help", "privacy", "terms", "delete-account"].includes(route.name);
        const detail = Platform.OS === "web" && !["index", "(tabs)", "(auth)", "preview"].includes(route.name);
        const scene = detail ? <WebDetailScene route={route.name}>{children}</WebDetailScene> : children;
        // All other scenes may depend on providers that are absent in a demo-only build.
        if (!supabase) {
          return guide || route.name === "index" || route.name === "preview"
            ? scene
            : <Redirect href="/" />;
        }

        // Authenticator enrollment owns its route lifetime outside the device lock cover.
        if (route.name === "security/mfa") return <SavedSignInBoundary>{scene}</SavedSignInBoundary>;

        // Sample data is independent of household access, even with a saved
        // sign-in. The Open app destination still performs its own check.
        const content = (guide || ["index", "preview", "(auth)", "security/delete-account", "family/accept"].includes(route.name))
          ? scene
          : <AccountAccessScene keepTabs={Platform.OS === "web" && route.name === "(tabs)"}>
              {route.name === "(tabs)"
                ? scene : <ReportingTimeZoneBoundary modal>{scene}</ReportingTimeZoneBoundary>}
            </AccountAccessScene>;

        return (
          <DeviceLockScene sensitive={["service-desk", "credit", "(auth)", "security/delete-account", "family/accept"].includes(route.name)}>
            {guide || route.name === "preview" ? content : <SavedSignInBoundary>{content}</SavedSignInBoundary>}
          </DeviceLockScene>
        );
      }}
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: "transparent" },
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="help" />
      <Stack.Screen name="privacy" />
      <Stack.Screen name="terms" />
      <Stack.Screen name="delete-account" />
      <Stack.Screen name="(auth)" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen
        name="transaction/[id]"
        options={{ presentation: "modal" }}
      />
      <Stack.Screen
        name="transaction/new"
        options={{ presentation: "modal" }}
      />
      <Stack.Screen name="review" options={{ presentation: "modal" }} />
      <Stack.Screen name="service-desk" options={{ presentation: "modal" }} />
      <Stack.Screen name="security/mfa" options={{ presentation: "modal" }} />
      <Stack.Screen name="security/delete-account" options={{ presentation: "modal" }} />
      <Stack.Screen name="holdings/index" options={{ presentation: Platform.OS === "web" ? "card" : "modal" }} />
      <Stack.Screen name="credit" options={{ presentation: "modal" }} />
      <Stack.Screen name="link/oauth" />
      <Stack.Screen name="account/activity/[id]" options={{ presentation: "modal" }} />
      <Stack.Screen name="account/history" options={{ presentation: "modal" }} />
      <Stack.Screen name="account/reconcile" options={{ presentation: "modal" }} />
      <Stack.Screen name="account/statement" options={{ presentation: "modal" }} />
      <Stack.Screen name="account/[id]" options={{ presentation: "modal" }} />
      <Stack.Screen
        name="account/duplicates"
        options={{ presentation: "modal" }}
      />
      <Stack.Screen name="account/new" options={{ presentation: "modal" }} />
      <Stack.Screen
        name="account/new-property"
        options={{ presentation: "modal" }}
      />
      <Stack.Screen
        name="categories/index"
        options={{ presentation: "modal" }}
      />
      <Stack.Screen name="tags/index" options={{ presentation: "modal" }} />
      <Stack.Screen name="rules/index" options={{ presentation: "modal" }} />
      <Stack.Screen name="export/index" options={{ presentation: "modal" }} />
      <Stack.Screen name="export/archive" options={{ presentation: "modal" }} />
      <Stack.Screen name="import/index" options={{ presentation: "modal" }} />
      <Stack.Screen name="family/index" options={{ presentation: Platform.OS === "web" ? "card" : "modal" }} />
      <Stack.Screen name="family/accept" options={{ presentation: "modal" }} />
    </Stack>
  );

  // Edge-to-edge Android windows can keep their full height even with
  // adjustResize. Account for the keyboard once, above all routed forms.
  // Padding measures the actual overlap, including when the OS already resized.
  const routes = Platform.OS === "android" ? (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      {stack}
    </KeyboardAvoidingView>
  ) : Platform.OS === "web" ? <WebNavigationTheme>{stack}</WebNavigationTheme> : stack;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        {Platform.OS === "web" ? <WebDestinationTitle /> : null}
        <ThemedStatusBar />
        {supabase ? (
          <AuthProvider client={supabase}>
            <AccountAccessQueries makeQueryClient={makeQueryClient}>
              <DeviceLockProvider>
                <NativePushProvider>
                  {routes}
                  {Platform.OS !== "web" ? <HomeShortcuts /> : null}
                </NativePushProvider>
              </DeviceLockProvider>
            </AccountAccessQueries>
          </AuthProvider>
        ) : (
          routes
        )}
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
