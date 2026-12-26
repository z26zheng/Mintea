import { useEffect } from 'react';
import { useRouter, useSegments, type ErrorBoundaryProps } from 'expo-router';
import { canRecoverToProfile, profileIdentityHref } from '../lib/appDestinations';
import { isSupabaseConfigured } from '../lib/supabase';
import { recoverSignedOutWebLogin } from '../lib/webSignInRecovery';

const signInScreens = new Set(['/sign-in', '/forgot-password', '/reset-password', '/verify-mfa', '/family/accept']);
const profile = { href: `/settings?${new URLSearchParams(profileIdentityHref.params)}`, label: 'Open Profile' };
const home = { href: '/', label: 'Go to Mintea home' };
const help = { href: '/help', label: 'Open Mintea Help' };

// The startup message lives outside React so that a failed initial script
// still leaves a way to reload. It contains no URL or account data.
export function finishWebStartup() {
  document.getElementById('mintea-opening')?.remove();
  document.documentElement.removeAttribute('data-mintea-opening-theme');
}

/** Keep the other tabs and their drafts mounted when just one route fails. */
export function WebScreenError(props: ErrorBoundaryProps) {
  const router = useRouter();
  const segments: readonly string[] = useSegments();
  // The surrounding calendar boundary can take the reader directly to Settings.
  if (props.error?.name === 'ReportingTimeZoneError') throw props.error;
  const canOpenProfile = isSupabaseConfigured && canRecoverToProfile(segments);
  return <WebRouteRecovery {...props} onBack={router.canGoBack() ? () => {
    if (router.canGoBack()) router.back();
  } : undefined} canOpenProfile={canOpenProfile} />;
}

export function WebRouteRecovery({ error, retry, onBack, canOpenProfile }: ErrorBoundaryProps & {
  onBack?: () => void; canOpenProfile?: boolean;
}) {
  useEffect(finishWebStartup, []);
  // React.lazy retains a rejected import. Retrying the same component cannot
  // fetch a new version of its script after a deployment.
  const missingScript = error?.name === 'AsyncRequireError' || error?.name === 'ChunkLoadError';
  useEffect(() => {
    if (missingScript) recoverSignedOutWebLogin(window);
  }, [missingScript]);
  // Keep an escape outside the navigator when the root layout or a route
  // download fails. Help remains public during password and email recovery.
  const path = typeof window === 'undefined' ? '' : window.location.pathname.replace(/\/+$/, '');
  const destination = !path || path.startsWith('/auth/') || signInScreens.has(path) ? help : canOpenProfile ? profile : home;
  const showDestination = !onBack || destination === profile;
  return (
    <div className="mintea-recovery">
      <div>
        <img src="/favicon.ico" alt="Mintea" width={40} height={40} />
        <div role="alert">
          <h1>{missingScript ? 'This page couldn’t load' : 'Something interrupted this page'}</h1>
          <p>{missingScript ? 'Check your connection. A newer version of Mintea may also be available.'
            : 'Try opening this page again. If it still won’t open, reload Mintea.'}</p>
        </div>
        <p>{showDestination ? 'Leaving this page or reloading' : 'Reloading'} can discard unsaved changes in this tab.</p>
        <div className="mintea-recovery-actions">
          {!missingScript ? <button type="button" onClick={() => { void retry(); }}>Try again</button> : null}
          {onBack ? <button type="button" onClick={onBack}>Go back</button> : null}
          {showDestination ? <a href={destination.href} referrerPolicy="no-referrer">{destination.label}</a> : null}
          <button type="button" onClick={() => window.location.reload()}>Reload Mintea</button>
        </div>
      </div>
    </div>
  );
}
