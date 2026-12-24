import "../global.css";

import { Fragment, useEffect, useMemo } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { AuthProvider, useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { ThemeProvider, useTheme } from "../lib/theme";
import { SessionGuard } from "../components/SessionGuard";

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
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

function SessionStack() {
  const { sessionVersion } = useAuth();
  return <MinteaStack sessionVersion={sessionVersion} />;
}

function MinteaStack({ sessionVersion = 0 }: { sessionVersion?: number }) {
  const queryClient = useMemo(makeQueryClient, [sessionVersion]);
  useEffect(() => () => queryClient.clear(), [queryClient]);

  const stack = (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: "transparent" },
      }}
      // Remount drafts and query observers while preserving the active route
      // and its deep-link parameters in the root navigator.
      // Keep the auth navigator mounted, or leaving password recovery can
      // reset it to an unrelated route and lose the chosen exit destination.
      screenLayout={({ children, route }) => route.name === '(auth)' ? children : (
        <Fragment key={sessionVersion}>
          {supabase ? <SessionGuard name={route.name}>{children}</SessionGuard> : children}
        </Fragment>
      )}
    >
      <Stack.Screen name="index" />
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
      <Stack.Screen name="reports/index" options={{ presentation: "modal" }} />
      <Stack.Screen name="import/index" options={{ presentation: "modal" }} />
      <Stack.Screen name="family/index" options={{ presentation: "modal" }} />
      <Stack.Screen name="family/accept" options={{ presentation: "modal" }} />
    </Stack>
  );

  return <QueryClientProvider client={queryClient}>{stack}</QueryClientProvider>;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <ThemedStatusBar />
        {/* Without configuration `index` renders the setup guide. */}
        {supabase ? (
          <AuthProvider client={supabase}>
            <SessionStack />
          </AuthProvider>
        ) : (
          <MinteaStack />
        )}
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
