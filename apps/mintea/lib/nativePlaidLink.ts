import type PlaidSdk from 'react-native-plaid-link-sdk';
import { plaidLinkExitMessage, plaidStatementRecovery, type PlaidStatementRecovery } from '@mintea/core/domain/connectionHealth';

type Foreground = {
  currentState: string | null;
  addEventListener(event: 'change', listener: () => void): { remove(): void };
};

type Sdk = Pick<typeof PlaidSdk, 'createPlaidLinkSession' | 'openLinkSession' | 'addListener'>;

export type PlaidLinkAttempt = {
  requestToken(): Promise<string | null>;
  complete(publicToken: string | null): Promise<void>;
  reset(): void;
  fail(message?: string, statementRecovery?: PlaidStatementRecovery): void;
  settled?(): void;
};

type Attempt = PlaidLinkAttempt & { presentation(): Promise<'ready' | 'wait' | 'cancel'> };
type Phase = 'idle' | 'preparing' | 'open' | 'finishing' | 'restart';

const PLAID_SETUP_TIMEOUT_MS = 45_000;
const MISSING_EXIT_CALLBACK_MS = 3_000;
export const PLAID_RESTART_REQUIRED = 'Close Plaid if it is still open. If the connection does not clear, fully close and reopen Mintea before trying again.';

/** Own the SDK's shared session across React scene suspension and foregrounding. */
export function createNativePlaidLauncher(sdk: Sdk, app: Foreground, setupMs = PLAID_SETUP_TIMEOUT_MS) {
  let active: { resume: () => void; cancel: () => void } | null = null;
  let phase: Phase = 'idle';
  const listeners = new Set<() => void>();
  const retiredSessions = new Set<string>();

  function publish(next: Phase) {
    phase = next;
    for (const listener of listeners) listener();
  }

  function start(attempt: Attempt): boolean {
    if (active) return false;
    active = { resume: notifyReady, cancel };
    let terminal = false;
    let opening = false;
    let abandoned = false;
    let sessionId: string | undefined;
    let next: (() => Promise<void>) | null = null;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    let readiness = 0;
    const visibility = app.addEventListener('change', notifyReady);
    // This deadline ends at the SDK open call. The bank may then keep the
    // reader in its app or browser for as long as it needs to complete OAuth.
    const setup = setTimeout(() => finish(() => attempt.fail('Plaid Link took too long to get ready. Try again.')), setupMs);

    function matches(id?: string) {
      return !terminal && opening && Boolean(id && !retiredSessions.has(id) && (!sessionId || id === sessionId));
    }

    function finish(action?: () => void | Promise<void>) {
      if (terminal) return;
      terminal = true;
      next = null;
      clearTimeout(setup);
      clearTimeout(exitTimer);
      visibility.remove();
      subscriptions.forEach((subscription) => subscription.remove());
      if (sessionId) retiredSessions.add(sessionId);
      publish('finishing');
      void Promise.resolve().then(action).catch(() => attempt.fail()).finally(() => {
        active = null;
        if (!abandoned) attempt.settled?.();
        publish('idle');
      });
    }

    function cancel() {
      if (terminal || abandoned || app.currentState !== 'active') return;
      // The SDK has no native teardown. Wait for this session to finish
      // or for the reader to restart the app before opening another one.
      if (opening) {
        abandoned = true;
        publish('restart');
        attempt.fail(PLAID_RESTART_REQUIRED);
        attempt.settled?.();
      } else finish(attempt.reset);
    }

    function notifyReady() {
      readiness++;
      resume();
    }

    function resume() {
      if (!next || app.currentState !== 'active') return;
      const action = next;
      next = null;
      void action().catch(() => {
        // An OPEN event proves Link took control even if the native call failed.
        if (!sessionId) finish(abandoned ? undefined : () => attempt.fail());
      });
    }

    function whenActive(action: () => Promise<void>) {
      if (terminal) return;
      next = action;
      resume();
    }

    function reportExit(code: unknown) {
      attempt.fail(plaidLinkExitMessage(code), plaidStatementRecovery(code));
    }

    // Native handlers broadcast to every subscriber. A completed or
    // canceled session must never authorize a subsequent attempt.
    const subscriptions = [
      sdk.addListener('PlaidLink.onEvent', ({ eventName, metadata }) => {
        const id = metadata?.linkSessionId;
        if (!matches(id)) return;
        if (eventName === 'OPEN' || eventName === 'OPEN_OAUTH') sessionId = id;
        if (eventName === 'EXIT' && exitTimer === undefined) {
          sessionId = id;
          // The provider exited. Give its callback priority if it arrives.
          exitTimer = setTimeout(() => finish(abandoned ? undefined : metadata?.errorCode
            ? () => reportExit(metadata.errorCode) : attempt.reset), MISSING_EXIT_CALLBACK_MS);
        }
      }),
      sdk.addListener('PlaidLink.onSuccess', ({ publicToken, metadata }) => {
        const id = metadata?.linkSessionId;
        if (!matches(id)) return;
        sessionId = id;
        finish(abandoned ? undefined : () => attempt.complete(publicToken));
      }),
      sdk.addListener('PlaidLink.onExit', ({ error, metadata }) => {
        const id = metadata?.linkSessionId;
        if (!matches(id)) {
          // The SDK's synthetic missing-session error has no Link ID.
          if (opening && !sessionId && !id && String(error?.errorType) === 'creation error') {
            finish(abandoned ? undefined : () => attempt.fail());
          }
          return;
        }
        sessionId = id;
        finish(abandoned ? undefined : error?.errorCode || error?.errorMessage
          ? () => reportExit(error.errorCode) : attempt.reset);
      }),
    ];
    publish('preparing');

    void Promise.resolve().then(() => terminal ? null : attempt.requestToken()).then((token) => {
      if (!token) {
        finish();
        return;
      }
      whenActive(async () => {
        await sdk.createPlaidLinkSession(token);

        async function present() {
          const checked = readiness;
          const permission = await attempt.presentation();
          if (terminal) return;
          if (permission === 'cancel') {
            finish(attempt.reset);
            return;
          }
          if (permission === 'wait' || app.currentState !== 'active') {
            next = present;
            if (checked !== readiness) resume();
            return;
          }
          clearTimeout(setup);
          opening = true;
          publish('open');
          await sdk.openLinkSession(false);
        }

        whenActive(present);
      });
    }).catch(() => finish(() => attempt.fail()));

    return true;
  }

  return {
    start,
    cancel: () => active?.cancel(),
    resume: () => active?.resume(),
    getSnapshot: () => phase,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
