import { useEffect } from 'react';
import { useRouter, type ErrorBoundaryProps } from 'expo-router';
import { recoverSignedOutWebLogin } from '../lib/webSignInRecovery';

// The startup message lives outside React so that a failed initial script
// still leaves a way to reload. It contains no URL or account data.
export function finishWebStartup() {
  document.getElementById('mintea-opening')?.remove();
  document.documentElement.removeAttribute('data-mintea-opening-theme');
}

/** Keep the other tabs and their drafts mounted when just one route fails. */
export function WebScreenError(props: ErrorBoundaryProps) {
  const router = useRouter();
  // The surrounding calendar boundary can take the reader directly to Settings.
  if (props.error?.name === 'ReportingTimeZoneError') throw props.error;
  return <WebRouteRecovery {...props} onBack={router.canGoBack() ? () => {
    if (router.canGoBack()) router.back();
  } : undefined} />;
}

export function WebRouteRecovery({ error, retry, onBack }: ErrorBoundaryProps & { onBack?: () => void }) {
  useEffect(finishWebStartup, []);
  // React.lazy retains a rejected import. Retrying the same component cannot
  // fetch a new version of its script after a deployment.
  const missingScript = error?.name === 'AsyncRequireError' || error?.name === 'ChunkLoadError';
  useEffect(() => {
    if (missingScript) recoverSignedOutWebLogin(window);
  }, [missingScript]);
  return (
    <div className="mintea-recovery">
      <div>
        <img src="/favicon.ico" alt="Mintea" width={40} height={40} />
        <div role="alert">
          <h1>{missingScript ? 'This page couldn’t load' : 'Something interrupted this page'}</h1>
          <p>{missingScript ? 'Check your connection. A newer version of Mintea may also be available.'
            : 'Try opening this page again. If it still won’t open, reload Mintea.'}</p>
        </div>
        <p>Reloading can discard unsaved changes in this tab.</p>
        <div className="mintea-recovery-actions">
          {!missingScript ? <button type="button" onClick={() => { void retry(); }}>Try again</button> : null}
          {onBack ? <button type="button" onClick={onBack}>Go back</button> : null}
          <button type="button" onClick={() => window.location.reload()}>Reload Mintea</button>
        </div>
      </div>
    </div>
  );
}
