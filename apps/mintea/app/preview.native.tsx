import { Redirect } from 'expo-router';

import { NativeSampleHousehold } from '../components/sample/NativeSampleHousehold';
import { useAuth } from '../lib/auth';
import { isSupabaseConfigured } from '../lib/supabase';

function ConfiguredSample() {
  const { session, isLoading, isRecoveringPassword, signInRestore } = useAuth();
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  return <NativeSampleHousehold configured signedIn={Boolean(session)} authPending={isLoading || Boolean(signInRestore)} />;
}

export default function NativePreview() {
  return isSupabaseConfigured ? <ConfiguredSample /> : <NativeSampleHousehold configured={false} signedIn={false} />;
}
