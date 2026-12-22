import { Redirect } from 'expo-router';

import { NativeSampleHousehold } from '../components/sample/NativeSampleHousehold';
import { Loading } from '../components/ui';
import { useAuth } from '../lib/auth';
import { isSupabaseConfigured } from '../lib/supabase';

function ConfiguredSample() {
  const { session, isLoading, isRecoveringPassword } = useAuth();
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  if (isLoading) return <Loading label="Opening sample household…" />;
  return <NativeSampleHousehold configured signedIn={Boolean(session)} />;
}

export default function NativePreview() {
  return isSupabaseConfigured ? <ConfiguredSample /> : <NativeSampleHousehold configured={false} signedIn={false} />;
}
