import { Stack } from 'expo-router';

import { SessionGuard } from '../../components/SessionGuard';
import { hasSupabaseClient, useAuth } from '../../lib/auth';

export default function AuthLayout() {
  return hasSupabaseClient ? <AuthRoutes /> : <Stack screenOptions={{ headerShown: false }} />;
}

function AuthRoutes() {
  const { sessionVersion } = useAuth();
  return (
    <Stack
      screenOptions={{ headerShown: false }}
      screenLayout={({ children, route }) => (
        <SessionGuard key={sessionVersion} name={`(auth)/${route.name}`}>{children}</SessionGuard>
      )}
    />
  );
}
